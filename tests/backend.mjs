import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import worker from '../worker/index.mjs';
const origin='https://sid197.github.io',clientId='test.apps.googleusercontent.com';
const storage=new DatabaseSync(':memory:');
storage.exec(await readFile(new URL('../worker/schema.sql',import.meta.url),'utf8'));
storage.prepare("INSERT INTO eg_organizers(email,role) VALUES(?,'owner'),(?,'organizer')").run('owner@gmail.com','organizer@gmail.com');
// D1-compatible test adapter over a real SQLite engine, not a mocked SQL parser.
const DB={prepare(sql){return {bind(...args){return {async first(){return storage.prepare(sql).get(...args)??null;},async all(){return {results:storage.prepare(sql).all(...args)};},async run(){const r=storage.prepare(sql).run(...args);return {success:true,meta:{changes:Number(r.changes)}};}};}};}};
const env={APP_ORIGIN:origin,DB,GOOGLE_CLIENT_ID:clientId,GOOGLE_CLIENT_SECRET:'test-secret',GOOGLE_REFRESH_TOKEN:'test-refresh'};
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
const folders=new Set(),files=new Map();let upload=null;
const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'Content-Type':'application/json'}});
globalThis.fetch=async(raw,opts={})=>{
 const u=new URL(raw),method=opts.method||'GET',auth=opts.headers?.Authorization;
 if(u.href==='https://www.googleapis.com/oauth2/v3/certs')return json({keys:[jwk]});
 if(u.origin==='https://oauth2.googleapis.com'){assert.equal(opts.body.get('refresh_token'),'test-refresh');return json({access_token:'google-access',expires_in:3600});}
 if(u.origin==='https://www.googleapis.com'){
  assert.equal(auth,'Bearer google-access');
  if(u.pathname==='/drive/v3/files'&&method==='POST'){const id='folder-'+(folders.size+1);folders.add(id);return json({id});}
  if(u.pathname==='/upload/drive/v3/files'&&method==='POST'){upload=JSON.parse(opts.body);assert.ok(folders.has(upload.parents[0]));return new Response(null,{headers:{location:'https://www.googleapis.com/upload/drive/v3/files?upload_id=test'}});}
  if(u.pathname==='/upload/drive/v3/files'&&method==='PUT'){const id='photo-'+(files.size+1);files.set(id,new Uint8Array(opts.body));return json({id});}
  if(u.searchParams.get('alt')==='media'){const f=files.get(u.pathname.split('/').pop());return f?new Response(f):json({},404);}
 }
 throw Error('Unexpected mock request '+raw);
};
const call=(op,p={},user,extra={})=>worker.fetch(new Request('https://event-gallery.example.workers.dev/?op='+op,{method:'POST',headers:{origin,'content-type':'application/json',...(user?{authorization:'Bearer '+user}:{}),...extra.headers},body:extra.body??JSON.stringify(p)}),env);
const parse=async(r,status=200)=>{assert.equal(r.status,status,await r.clone().text());return r.json();};
assert.equal((await call('create',{title:'Bad',kind:'Trip'})).status,401);
assert.equal((await call('dashboard',{},stranger)).status,403);
assert.equal((await call('dashboard',{},owner,{headers:{origin:'https://evil.example'}})).status,403);
const expired=await signed('owner@gmail.com','user-owner',{exp:now-1});
assert.equal((await call('dashboard',{},expired)).status,401);
const wrongAud=await signed('owner@gmail.com','user-owner',{aud:'wrong.apps.googleusercontent.com'});
assert.equal((await call('dashboard',{},wrongAud)).status,401);
const [hh,pp,ss]=owner.split('.');
const fake=hh+'.'+b64(JSON.stringify({...JSON.parse(Buffer.from(pp,'base64url').toString()),sub:'fake-user'}))+'.'+ss;
assert.equal((await call('dashboard',{},fake)).status,401);
assert.equal((await call('dashboard',{},await signed('personal@example.com','external-account'))).status,403);
const a=(await parse(await call('create',{title:'Wedding',kind:'Wedding',event_date:'2027-02-01'},owner))).event;
const b=(await parse(await call('create',{title:'Birthday',kind:'Birthday'},organizer))).event;
assert.notEqual(a.event_key,b.event_key);assert.equal(a.event_key.length,64);assert.notEqual(a.drive_folder_id,b.drive_folder_id);assert.equal(folders.size,2);
assert.equal((await parse(await call('dashboard',{},owner))).events.length,2);
assert.equal((await parse(await call('dashboard',{},organizer))).events.length,1);
assert.equal((await call('dashboard',{},await signed('owner@gmail.com','different-sub'))).status,403);
assert.equal((await call('toggle',{id:a.id,active:false},organizer)).status,404);
assert.equal((await call('organizer-add',{email:'x@gmail.com'},organizer)).status,403);
await parse(await call('organizer-add',{email:'new@gmail.com'},owner));
await parse(await call('organizer-toggle',{email:'organizer@gmail.com',enabled:false},owner));
assert.equal((await call('dashboard',{},organizer)).status,403);
await parse(await call('organizer-toggle',{email:'organizer@gmail.com',enabled:true},owner));
assert.equal((await parse(await call('dashboard',{},organizer))).events.length,1);
const initial=await parse(await call('gallery',{key:a.event_key}));assert.equal(initial.photos.length,0);assert.deepEqual(Object.keys(initial.event).sort(),['event_date','kind','title']);
const jpeg=Uint8Array.from([255,216,255,224,1,2,3,255,217]);
const uploadOne=(key,name='test.jpg',body=jpeg)=>call('upload',{},null,{headers:{'x-event-key':key,'x-file-name':name},body});
const p=await parse(await uploadOne(a.event_key),201);
const gallery=await parse(await call('gallery',{key:a.event_key}));assert.equal(gallery.photos.length,1);assert.equal(gallery.photos[0].id,p.id);assert.ok(!('drive_file_id' in gallery.photos[0]));
assert.equal((await parse(await call('gallery',{key:b.event_key}))).photos.length,0);
assert.equal((await call('download',{key:b.event_key,id:p.id})).status,404);
const d=await call('download',{key:a.event_key,id:p.id});assert.equal(d.status,200);assert.deepEqual(new Uint8Array(await d.arrayBuffer()),jpeg);
assert.equal((await uploadOne(a.event_key,'bad.svg',new TextEncoder().encode('<svg>'))).status,415);
assert.equal((await call('upload',{},null,{headers:{'x-event-key':a.event_key,'x-file-name':'big.jpg','content-length':'11000000'},body:jpeg})).status,413);
// Rate limit check with 29 recent reservation rows + prior photo.
const reserve=storage.prepare("INSERT INTO eg_photos(id,event_id,name,mime,size_bytes) VALUES(?,?,?,'image/jpeg',1)");
for(let i=0;i<29;i++)reserve.run(crypto.randomUUID(),a.id,'pending.jpg');
assert.equal((await uploadOne(a.event_key)).status,429);
storage.prepare("DELETE FROM eg_photos WHERE event_id=? AND drive_file_id IS NULL").run(a.id);
// 500 total, but old enough not to trigger minute rate cap.
const oldReserve=storage.prepare("INSERT INTO eg_photos(id,event_id,name,mime,size_bytes,created_at) VALUES(?,?,?,'image/jpeg',1,'2000-01-01T00:00:00.000Z')");
for(let i=0;i<499;i++)oldReserve.run(crypto.randomUUID(),a.id,'pending.jpg');
assert.equal((await uploadOne(a.event_key)).status,429);
storage.prepare("DELETE FROM eg_photos WHERE event_id=? AND drive_file_id IS NULL").run(a.id);
// 2 GiB cap: 204 x 10 MiB = 2040 MiB; reserve 8 MiB more, then reject next photo.
const full=storage.prepare("INSERT INTO eg_photos(id,event_id,name,mime,size_bytes,created_at) VALUES(?,?,?,'image/jpeg',?,'2000-01-01T00:00:00.000Z')");
for(let i=0;i<204;i++)full.run(crypto.randomUUID(),b.id,'old.jpg',10485760);
full.run(crypto.randomUUID(),b.id,'old.jpg',8388608);
assert.equal((await uploadOne(b.event_key)).status,429);
await parse(await call('toggle',{id:a.id,active:false},owner));
assert.equal((await call('gallery',{key:a.event_key})).status,404);
assert.equal((await call('download',{key:a.event_key,id:p.id})).status,404);
await parse(await call('toggle',{id:a.id,active:true},owner));
const rotated=(await parse(await call('rotate',{id:a.id},owner))).event;
assert.equal((await call('gallery',{key:a.event_key})).status,404);assert.equal((await parse(await call('gallery',{key:rotated.event_key}))).photos.length,1);
console.log('PASS: real SQLite schema and quotas; RSA signature, audience, expiry and stable-sub checks; role isolation; private Drive folder/file mocks; exact photo bytes; event close and QR rotation.');
