import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import worker from '../worker/index.mjs';
const origin='https://sid197.github.io',clientId='test.apps.googleusercontent.com';
const storage=new DatabaseSync(':memory:');
storage.exec(await readFile(new URL('../worker/schema.sql',import.meta.url),'utf8'));
storage.exec(await readFile(new URL('../worker/v2-personal.sql',import.meta.url),'utf8'));
storage.prepare("INSERT INTO eg_organizers(email,role) VALUES(?,'owner'),(?,'organizer')").run('owner@gmail.com','organizer@gmail.com');
// D1-compatible test adapter over a real SQLite engine, not a mocked SQL parser.
const DB={prepare(sql){const statement=(args)=>({async first(){return storage.prepare(sql).get(...args)??null;},async all(){return {results:storage.prepare(sql).all(...args)};},async run(){const r=storage.prepare(sql).run(...args);return {success:true,meta:{changes:Number(r.changes)}};}});return {...statement([]),bind(...args){return statement(args);}};}};
const env={APP_ORIGIN:origin,APP_URL:origin+'/Event-Gallery/',OAUTH_REDIRECT_URI:'https://event-gallery.example.workers.dev/oauth/callback',OWNER_EMAIL:'owner@gmail.com',ADMIN_EMAIL:'admin@gmail.com',DRIVE_TOKEN_KEY:'ab'.repeat(32),DB,GOOGLE_CLIENT_ID:clientId,GOOGLE_CLIENT_SECRET:'test-secret',GOOGLE_REFRESH_TOKEN:'test-refresh'};
const {privateKey,publicKey}=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const jwk={...await crypto.subtle.exportKey('jwk',publicKey),alg:'RS256',kid:'test-key'};
const b64=x=>Buffer.from(x).toString('base64url');
const now=Math.floor(Date.now()/1000);
async function signed(email,sub,overrides={}){
 const h=b64(JSON.stringify({alg:'RS256',kid:jwk.kid})),p=b64(JSON.stringify({iss:'https://accounts.google.com',aud:clientId,sub,email,email_verified:true,iat:now-1,exp:now+3600,...overrides}));
 const sig=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',privateKey,new TextEncoder().encode(h+'.'+p));
 return h+'.'+p+'.'+b64(sig);
}
const owner=await signed('owner@gmail.com','user-owner'),organizer=await signed('organizer@gmail.com','user-organizer'),stranger=await signed('stranger@gmail.com','user-stranger');
const admin=await signed('admin@gmail.com','user-admin');
// Simulate a real V2 encrypted connection, then run the migration twice.
const enc=new TextEncoder(),iv=crypto.getRandomValues(new Uint8Array(12)),hex=b=>Buffer.from(b).toString('hex');
const key=await crypto.subtle.importKey('raw',Buffer.from(env.DRIVE_TOKEN_KEY,'hex'),'AES-GCM',false,['encrypt']);
const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode('Event Gallery Drive v2:user-owner')},key,enc.encode('old-owner-refresh'));
storage.prepare("UPDATE eg_organizers SET google_sub='user-owner' WHERE email='owner@gmail.com'").run();
storage.prepare("INSERT INTO eg_drive_connection VALUES(1,?,?,?,?,?)").run('user-owner','owner@gmail.com',hex(iv),hex(cipher),new Date().toISOString());
const migration=await readFile(new URL('../worker/v3-users.sql',import.meta.url),'utf8');
storage.exec(migration);storage.exec(migration);
assert.equal(storage.prepare('SELECT ciphertext FROM eg_user_drive_connection WHERE owner_sub=?').get('user-owner').ciphertext,hex(cipher));
const folders=new Map(),files=new Map(),uploads=new Map();let oauthExchange;
const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'Content-Type':'application/json'}});
const refreshOwners=new Map([['old-owner-refresh','owner@gmail.com']]);
globalThis.fetch=async(raw,opts={})=>{
 const u=new URL(raw),method=opts.method||'GET',auth=opts.headers?.Authorization;
 if(u.href==='https://www.googleapis.com/oauth2/v3/certs')return json({keys:[jwk]});
 if(u.origin==='https://oauth2.googleapis.com'){
   if(opts.body.get('grant_type')==='authorization_code'){
     assert.equal(opts.body.get('redirect_uri'),env.OAUTH_REDIRECT_URI);
     assert.equal(opts.body.get('code_verifier'),oauthExchange.verifier);
     const refresh='refresh-'+oauthExchange.email;refreshOwners.set(refresh,oauthExchange.email);
     return json({id_token:await signed(oauthExchange.email,oauthExchange.sub,{nonce:oauthExchange.nonce}),refresh_token:refresh,access_token:'drive-'+oauthExchange.email,scope:'openid email https://www.googleapis.com/auth/drive.file'});
   }
   const ownerEmail=refreshOwners.get(opts.body.get('refresh_token'));
   assert.ok(ownerEmail,'Only real per-account tokens may be used');
   return json({access_token:'drive-'+ownerEmail,expires_in:3600});
 }
 if(u.origin==='https://www.googleapis.com'){
  const email=auth?.replace('Bearer drive-','');
  assert.ok([...refreshOwners.values()].includes(email),'Valid owner token required');
  if(u.pathname==='/drive/v3/about')return json({user:{emailAddress:email},storageQuota:{limit:'16106127360',usage:'1073741824'}});
  if(u.pathname==='/drive/v3/files'&&method==='POST'){const id='folder-'+(folders.size+1);folders.set(id,email);return json({id});}
  if(u.pathname==='/upload/drive/v3/files'&&method==='POST'){const upload=JSON.parse(opts.body);assert.equal(folders.get(upload.parents[0]),email);const id=String(uploads.size+1);uploads.set(id,email);return new Response(null,{headers:{location:'https://www.googleapis.com/upload/drive/v3/files?upload_id='+id}});}
  if(u.pathname==='/upload/drive/v3/files'&&method==='PUT'){assert.equal(uploads.get(u.searchParams.get('upload_id')),email);const id='photo-'+(files.size+1);files.set(id,{email,bytes:new Uint8Array(opts.body)});return json({id});}
  if(u.searchParams.get('alt')==='media'){const f=files.get(u.pathname.split('/').pop());assert.equal(f?.email,email);return f?new Response(f.bytes):json({},404);}
 }
 throw Error('Unexpected mock request '+raw);
};
const call=(op,p={},user,extra={})=>worker.fetch(new Request('https://event-gallery.example.workers.dev/?op='+op,{method:'POST',headers:{origin,'content-type':'application/json',...(user?{authorization:'Bearer '+user}:{}),...extra.headers},body:extra.body??JSON.stringify(p)}),env);
const parse=async(r,status=200)=>{assert.equal(r.status,status,await r.clone().text());return r.json();};
const status=async(op,p,user,n)=>assert.equal((await call(op,p,user)).status,n,op);
assert.equal((await call('dashboard',{},owner,{headers:{origin:'https://evil.example'}})).status,403);
await status('dashboard',{},await signed('owner@gmail.com','user-owner',{exp:now-1}),401);
await status('dashboard',{},await signed('owner@gmail.com','user-owner',{aud:'other'}),401);
await status('dashboard',{},await signed('owner@gmail.com','different-sub'),403);
await status('dashboard',{},stranger,403);
const old=await parse(await call('dashboard',{},owner));assert.equal(old.user.role,'organizer');assert.equal(old.drive.mode,'encrypted');
assert.equal((await parse(await call('drive-test',{},owner))).email,'owner@gmail.com');
const ad=await parse(await call('dashboard',{},admin));assert.equal(ad.user.role,'admin');assert.deepEqual(ad.events,[]);assert.equal(ad.drive,null);
await status('admin-list',{},owner,403);await status('create',{title:'No',kind:'Trip'},admin,403);await status('drive-start',{},admin,403);
await parse(await call('admin-registration',{enabled:true},admin));
const registered=await parse(await call('dashboard',{},stranger));assert.equal(registered.user.role,'organizer');assert.equal(registered.drive.mode,'disconnected');
await status('create',{title:'No',kind:'Trip'},stranger,503);
const a=(await parse(await call('create',{title:'Personal',kind:'Trip'},owner))).event;
const auth=async(user,email,sub)=>{
 const start=await parse(await call('drive-start',{},user));const q=new URL(start.authorization_url).searchParams;
 const pending=storage.prepare('SELECT * FROM eg_drive_oauth WHERE owner_sub=?').get('user-stranger');
 oauthExchange={email,sub,nonce:q.get('nonce'),verifier:pending.verifier};
 return worker.fetch(new Request(env.OAUTH_REDIRECT_URI+'?state='+q.get('state')+'&code=test'),env);
};
let cb=await auth(stranger,'owner@gmail.com','user-owner');assert.equal(new URL(cb.headers.get('Location')).searchParams.get('drive'),'account');
assert.equal(storage.prepare('SELECT count(*) AS n FROM eg_user_drive_connection').get().n,1);
cb=await auth(stranger,'stranger@gmail.com','user-stranger');assert.equal(new URL(cb.headers.get('Location')).searchParams.get('drive'),'connected');
assert.equal((await parse(await call('drive-test',{},stranger))).email,'stranger@gmail.com');
const b=(await parse(await call('create',{title:'Other',kind:'Birthday'},stranger))).event;
assert.equal(folders.get(a.drive_folder_id),'owner@gmail.com');assert.equal(folders.get(b.drive_folder_id),'stranger@gmail.com');
assert.deepEqual((await parse(await call('dashboard',{},stranger))).events.map(x=>x.id),[b.id]);
assert.deepEqual((await parse(await call('dashboard',{},owner))).events.map(x=>x.id),[a.id]);
await status('toggle',{id:a.id,active:false},stranger,404);await status('rotate',{id:b.id},owner,404);
const jpeg=new Uint8Array([255,216,255,224,0,1,2,3,255,217]);
async function photo(event,name){
 return parse(await call('upload',{},undefined,{headers:{'content-type':'application/octet-stream','x-event-key':event.event_key,'x-file-name':name},body:jpeg}),201);
}
const p1=await photo(a,'first.jpg'),p2=await photo(b,'second.jpg');
assert.equal((await parse(await call('gallery',{key:b.event_key}))).photos[0].id,p2.id);
await status('download',{key:a.event_key,id:p2.id},undefined,404);
const download=await call('download',{key:b.event_key,id:p2.id});assert.equal(download.status,200);assert.deepEqual(new Uint8Array(await download.arrayBuffer()),jpeg);
await parse(await call('admin-user',{email:'stranger@gmail.com',enabled:false},admin));
await status('dashboard',{},stranger,403);await status('gallery',{key:b.event_key},undefined,404);await status('download',{key:b.event_key,id:p2.id},undefined,404);
await status('admin-user',{email:'admin@gmail.com',enabled:false},admin,403);
await parse(await call('admin-user',{email:'stranger@gmail.com',enabled:true},admin));
assert.equal((await parse(await call('gallery',{key:b.event_key}))).photos.length,1);
await parse(await call('admin-registration',{enabled:false},admin));
await status('dashboard',{},await signed('new@gmail.com','new-sub'),403);
await status('dashboard',{},stranger,200);
const directory=await parse(await call('admin-list',{search:'stranger',offset:0},admin));assert.equal(directory.matched,1);assert.equal(directory.users[0].event_count,1);assert.ok(!JSON.stringify(directory).includes('ciphertext'));assert.ok(!JSON.stringify(directory).includes(b.event_key));
const rotated=(await parse(await call('rotate',{id:a.id},owner))).event;assert.notEqual(rotated.event_key,a.event_key);await status('gallery',{key:a.event_key},undefined,404);
assert.equal((await parse(await call('gallery',{key:rotated.event_key}))).photos[0].id,p1.id);
console.log('V3 backend: idempotent V2 migration, separate admin, registration, Google verification, per-owner OAuth/storage, isolation, guest upload/download, suspension/restore and QR rotation passed.');
