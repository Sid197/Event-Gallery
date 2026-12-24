// Event Gallery — Cloudflare Worker. D1 and Drive access exist only on the server.
const BUILD = "3.0.0-users";
const MAX_BYTES = 10 * 1024 * 1024;
const types = ['Trip','Wedding','Birthday','Family function','Other'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const keyRe = /^[0-9a-f]{64}$/;
const token = () => Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');
class Fault extends Error { constructor(status,message){super(message);this.status=status;} }
const fail = (status,message) => {throw new Fault(status,message);};
const required = (env,key) => {const v=env[key];if(!v)fail(503,'The organizer needs to complete server setup.');return v;};
const headers = env => ({
  'Access-Control-Allow-Origin':env.APP_ORIGIN||'null',
  'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Access-Control-Allow-Headers':'authorization, content-type, x-event-key, x-file-name',
  'Vary':'Origin','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'
});
const json = (env,data,status=200) => new Response(JSON.stringify(data),{status,headers:{...headers(env),'Content-Type':'application/json; charset=utf-8'}});
async function readBytes(req,max){
  const len=Number(req.headers.get('content-length')||0);
  if(len>max)fail(413,'File is too large.');
  if(!req.body)fail(400,'Missing request data.');
  const reader=req.body.getReader();let total=0;const parts=[];
  try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>max){await reader.cancel();fail(413,'File is too large.');}parts.push(value);}}
  finally{reader.releaseLock();}
  if(parts.length===1)return parts[0];
  const bytes=new Uint8Array(total);let n=0;for(const part of parts){bytes.set(part,n);n+=part.length;}return bytes;
}
async function input(req){
  try{const v=JSON.parse(new TextDecoder().decode(await readBytes(req,16384)));if(!v||typeof v!=='object'||Array.isArray(v))fail(400,'Invalid request.');return v;}catch(e){if(e instanceof Fault)throw e;fail(400,'Invalid request.');}
}
const http = (url,opts={}) => fetch(url,{...opts,signal:AbortSignal.timeout(90000),redirect:'manual'});
const stmt = (env, q, ...params) => {
  if (!env.DB || typeof env.DB.prepare !== 'function') {
    fail(503, 'D1 database binding DB is missing or invalid.');
  }
  const prepared = env.DB.prepare(q);
  return params.length ? prepared.bind(...params) : prepared;
};
const one=(env,q,...params)=>stmt(env,q,...params).first();
const all=async(env,q,...params)=>(await stmt(env,q,...params).all()).results;
const run=(env,q,...params)=>stmt(env,q,...params).run();
const boolEvent=e=>({...e,active:!!e.active});

// Google ID tokens must be verified server-side. No tokens are accepted merely
// by decoding their payload. Cache Google's rotating public signing keys.
const jwksUrl='https://www.googleapis.com/oauth2/v3/certs';
let keys=new Map(),keysUntil=0,lastKeyFetch=0;
const decode64=s=>{
  if(typeof s!=='string'||!s||!/^[A-Za-z0-9_-]+$/.test(s))throw Error('Invalid base64url');
  return Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-s.length%4)%4)),c=>c.charCodeAt(0));
};
const decodeJson=s=>JSON.parse(new TextDecoder().decode(decode64(s)));
async function getGoogleKey(kid){
  const now=Date.now();
  if(now>=keysUntil||(!keys.has(kid)&&now-lastKeyFetch>=30000)){
    const r=await http(jwksUrl);
    if(!r.ok)fail(503,'Google sign-in verification is temporarily unavailable.');
    const j=await r.json(),next=new Map();
    for(const k of j.keys||[]){
      if(k.kty==='RSA'&&(!k.alg||k.alg==='RS256')&&k.kid){
        try{next.set(k.kid,await crypto.subtle.importKey('jwk',k,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']));}catch{}
      }
    }
    if(!next.size)fail(503,'Google sign-in verification is temporarily unavailable.');
    const cache=Number((r.headers.get('cache-control')||'').match(/max-age=(\d+)/)?.[1]||300);
    keys=next;lastKeyFetch=now;keysUntil=now+Math.max(30,Math.min(cache,3600))*1000;
  }
  const key=keys.get(kid);if(!key)fail(401,'Invalid Google sign-in. Sign in again.');return key;
}
async function googleIdentity(env,raw,expectedNonce){
  const clientId=required(env,'GOOGLE_CLIENT_ID');
  if(typeof raw!=='string'||raw.length>12000)fail(401,'Invalid Google sign-in.');
  let pieces,head,payload,sig;
  try{
    pieces=raw.split('.');if(pieces.length!==3)throw Error();
    head=decodeJson(pieces[0]);payload=decodeJson(pieces[1]);sig=decode64(pieces[2]);
    if(!head||!payload||head.alg!=='RS256'||typeof head.kid!=='string'||head.kid.length>200||head.crit)throw Error();
  }catch{fail(401,'Invalid Google sign-in.');}
  // Cheap claim rejection before fetching keys; trust claims only after signature verification.
  const now=Math.floor(Date.now()/1000);
  if(payload.aud!==clientId||(payload.azp&&payload.azp!==clientId)||!['accounts.google.com','https://accounts.google.com'].includes(payload.iss)||
    !Number.isSafeInteger(payload.exp)||payload.exp<=now||!Number.isSafeInteger(payload.iat)||payload.iat>now+60||
    (payload.nbf!==undefined&&(!Number.isSafeInteger(payload.nbf)||payload.nbf>now))||
    typeof payload.sub!=='string'||!payload.sub||payload.sub.length>255)
    fail(401,'Your Google session is invalid or expired. Sign in again.');
  let key;
  try {
    key = await getGoogleKey(head.kid);
  } catch (e) {
    if (e instanceof Fault) throw e;
    console.error('Google signing-key lookup failed:', e?.name || 'Error', e?.message || 'Unknown error');
    fail(502, 'Google signing-key lookup failed. Check Worker logs.');
  }
  let ok;
  try {
    ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig,
      new TextEncoder().encode(pieces[0] + '.' + pieces[1]));
  } catch (e) {
    console.error('Google signature verification failed:', e?.name || 'Error', e?.message || 'Unknown error');
    fail(502, 'Google signature verification failed. Check Worker logs.');
  }
  if(!ok)fail(401,'Invalid Google sign-in.');
  if(expectedNonce!==undefined && payload.nonce!==expectedNonce) fail(401,'Google authorization could not be verified.');
  const email=typeof payload.email==='string'?payload.email.trim().toLowerCase():'';
  if(payload.email_verified!==true||!email||email.length>254||(!email.endsWith('@gmail.com')&&!(typeof payload.hd==='string'&&payload.hd)))
    fail(403,'Use a verified Gmail or Google Workspace account.');
  return {id:payload.sub,email};
}
// ADMIN_EMAIL is server configuration, never supplied by the browser.
const adminEmail = env => {
  const email=required(env,'ADMIN_EMAIL').trim().toLowerCase();
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email===String(env.OWNER_EMAIL||'').trim().toLowerCase())
    fail(503,'Set a dedicated ADMIN_EMAIL different from the original personal account.');
  return email;
};
async function registration(env){
  const row=await one(env,'SELECT registration FROM eg_app_settings WHERE id=1');
  if(!row)fail(503,'Complete the V3 database migration.');
  return !!row.registration;
}
async function organizer(req,env){
  const auth=req.headers.get('authorization')||'';
  if(!auth.startsWith('Bearer '))fail(401,'Sign in with Google.');
  const u=await googleIdentity(env,auth.slice(7));
  const admin=u.email===adminEmail(env);
  // New accounts are inserted only when registration is open, except the configured admin.
  await run(env,`INSERT INTO eg_organizers(email,google_sub,role,enabled)
    SELECT ?,?,?,1 WHERE ?=1 OR EXISTS(SELECT 1 FROM eg_app_settings WHERE id=1 AND registration=1)
    ON CONFLICT(email) DO NOTHING`,u.email,u.id,admin?'owner':'organizer',admin?1:0);
  await run(env,'UPDATE eg_organizers SET google_sub=? WHERE email=? AND google_sub IS NULL AND enabled=1',u.id,u.email);
  const row=await one(env,'SELECT google_sub,enabled FROM eg_organizers WHERE email=?',u.email);
  if(!row)fail(403,'New registration is currently closed.');
  if(row.google_sub!==u.id||!row.enabled)fail(403,'This account is suspended or cannot be verified.');
  return {...u,role:admin?'admin':'organizer'};
}
async function getEvent(env,id,user){
  if(typeof id!=='string'||!uuid.test(id))fail(400,'Invalid event.');
  const e=await one(env,'SELECT * FROM eg_events WHERE id=? AND owner_id=?',id,user.id);
  if(!e)fail(404,'Event not found.');return e;
}
async function guestEvent(env,k){
  if(typeof k!=='string'||!keyRe.test(k))fail(404,'This event link is invalid.');
  const e=await one(env,`SELECT e.* FROM eg_events e JOIN eg_organizers u ON u.google_sub=e.owner_id
    WHERE e.event_key=? AND e.active=1 AND u.enabled=1 AND u.email<>?`,k,adminEmail(env));
  if(!e)fail(404,'This event is closed, unavailable or the link has changed.');return e;
}

const enc = new TextEncoder(), dec = new TextDecoder();
const asHex = b => Array.from(b, x=>x.toString(16).padStart(2,'0')).join('');
const fromHex = h => {
  if (typeof h !== 'string' || !/^(?:[0-9a-f]{2})+$/i.test(h)) throw Error('Invalid encoded data');
  return Uint8Array.from(h.match(/../g), x=>parseInt(x,16));
};
const b64url = b => btoa(String.fromCharCode(...b)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const digest = async text => new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(text)));
const stateHash = async state => asHex(await digest(state));
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
async function encryptionKey(env){
  const secret = required(env,'DRIVE_TOKEN_KEY');
  if (!/^[0-9a-f]{64}$/i.test(secret)) fail(503,'Drive encryption key must be a 64-character hexadecimal secret.');
  return crypto.subtle.importKey('raw',fromHex(secret),'AES-GCM',false,['encrypt','decrypt']);
}
const aad = sub => enc.encode('Event Gallery Drive v2:'+sub);
async function encryptRefresh(env,refresh,sub){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(sub)},await encryptionKey(env),enc.encode(refresh));
  return {iv:asHex(iv),ciphertext:asHex(new Uint8Array(ciphertext))};
}
async function decryptRefresh(env,row){
  try{
    return dec.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:fromHex(row.iv),additionalData:aad(row.owner_sub)},await encryptionKey(env),fromHex(row.ciphertext)));
  }catch(e){
    if(e instanceof Fault)throw e;
    fail(503,'Google Drive connection cannot be decrypted. Reconnect Drive.');
  }
}
async function driveRecord(env,sub){
  return one(env,'SELECT owner_sub,email,iv,ciphertext,connected_at FROM eg_user_drive_connection WHERE owner_sub=?',sub);
}
async function driveStatus(env,u){
  const row=await driveRecord(env,u.id);
  const configured=!!(env.APP_URL && env.OAUTH_REDIRECT_URI && /^[0-9a-f]{64}$/i.test(env.DRIVE_TOKEN_KEY||'') && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
  return {mode:row?'encrypted':'disconnected',email:u.email,connected_at:row?.connected_at||null,reconnect_ready:configured};
}
// No shared refresh-token fallback. Cache entries are keyed by subject and token version.
const accessCache=new Map();
async function googleAccess(env,sub){
  const clientId=required(env,'GOOGLE_CLIENT_ID');
  const row=await one(env,`SELECT d.* FROM eg_user_drive_connection d JOIN eg_organizers u ON u.google_sub=d.owner_sub
    WHERE d.owner_sub=? AND u.enabled=1 AND u.email<>? AND d.email=u.email`,sub,adminEmail(env));
  if(!row)fail(503,'The event organizer must connect their Google Drive in Settings.');
  const cached=accessCache.get(sub);
  if(cached&&cached.clientId===clientId&&cached.version===row.iv&&cached.until>Date.now()+60000)return cached.value;
  const refresh=await decryptRefresh(env,row);
  const body=new URLSearchParams({client_id:clientId,client_secret:required(env,'GOOGLE_CLIENT_SECRET'),refresh_token:refresh,grant_type:'refresh_token'});
  const r=await http('https://oauth2.googleapis.com/token',{method:'POST',body});
  if(!r.ok)fail(503,'Google Drive is not connected. Ask the event organizer to reconnect Drive.');
  const j=await r.json();if(!j.access_token)fail(503,'Google Drive authorization failed.');
  if(accessCache.size>=100)accessCache.delete(accessCache.keys().next().value);
  accessCache.set(sub,{clientId,version:row.iv,value:j.access_token,until:Date.now()+(Number(j.expires_in)||3600)*1000});
  return j.access_token;
}
function oauthConfig(req,env){
  let app,callback;
  try{app=new URL(required(env,'APP_URL'));callback=new URL(required(env,'OAUTH_REDIRECT_URI'));}catch(e){if(e instanceof Fault)throw e;fail(503,'OAuth URLs are invalid.');}
  if(app.protocol!=='https:'||app.origin!==env.APP_ORIGIN||app.username||app.password||app.search||app.hash||callback.protocol!=='https:'||callback.origin!==new URL(req.url).origin||callback.pathname!=='/oauth/callback'||callback.username||callback.password||callback.search||callback.hash)fail(503,'OAuth callback or app URL configuration is invalid.');
  return {app,callback};
}
async function startDriveOAuth(req,env,u){
  const {callback}=oauthConfig(req,env);
  await encryptionKey(env);
  const clientId=required(env,'GOOGLE_CLIENT_ID');
  required(env,'GOOGLE_CLIENT_SECRET');
  const now=Date.now(),state=token(),nonce=token(),verifier=token();
  // Keep only the most recent authorization attempt for this owner.
  await run(env,'DELETE FROM eg_drive_oauth WHERE expires_at<=? OR owner_sub=?',now,u.id);
  await run(env,'INSERT INTO eg_drive_oauth(state_hash,owner_sub,nonce,verifier,expires_at) VALUES(?,?,?,?,?)',await stateHash(state),u.id,nonce,verifier,now+10*60*1000);
  const qs=new URLSearchParams({client_id:clientId,redirect_uri:callback.href,response_type:'code',scope:'openid email '+DRIVE_SCOPE,access_type:'offline',prompt:'consent select_account',login_hint:u.email,state,nonce,code_challenge:b64url(await digest(verifier)),code_challenge_method:'S256'});
  return {authorization_url:'https://accounts.google.com/o/oauth2/v2/auth?'+qs};
}
function oauthResult(env,app,status){
  const dest=new URL(app.href);
  dest.searchParams.set('drive',status);
  return new Response(null,{status:303,headers:{...headers(env),Location:dest.href}});
}
async function finishDriveOAuth(req,env){
  const {app,callback}=oauthConfig(req,env);
  const uri=new URL(req.url),state=uri.searchParams.get('state')||'',code=uri.searchParams.get('code')||'';
  if(!keyRe.test(state))return oauthResult(env,app,'invalid');
  // Atomic delete/return makes authorization codes single-use at this app.
  const pending=await one(env,'DELETE FROM eg_drive_oauth WHERE state_hash=? AND expires_at>? RETURNING owner_sub,nonce,verifier',await stateHash(state),Date.now());
  if(!pending)return oauthResult(env,app,'invalid');
  if(uri.searchParams.has('error'))return oauthResult(env,app,'cancelled');
  if(!code||code.length>4096)return oauthResult(env,app,'invalid');
  try{
    // Confirm that the verified owner still has permission.
    const approved=await one(env,"SELECT email FROM eg_organizers WHERE google_sub=? AND email<>? AND enabled=1",pending.owner_sub,adminEmail(env));
    if(!approved)return oauthResult(env,app,'account');
    const r=await http('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({client_id:required(env,'GOOGLE_CLIENT_ID'),client_secret:required(env,'GOOGLE_CLIENT_SECRET'),code,redirect_uri:callback.href,grant_type:'authorization_code',code_verifier:pending.verifier})});
    if(!r.ok)return oauthResult(env,app,'exchange');
    const j=await r.json();
    if(typeof j.refresh_token!=='string'||!j.refresh_token||typeof j.id_token!=='string')return oauthResult(env,app,'exchange');
    if(j.scope && !j.scope.split(/\s+/).includes(DRIVE_SCOPE))return oauthResult(env,app,'permission');
    const identity=await googleIdentity(env,j.id_token,pending.nonce);
    if(identity.id!==pending.owner_sub||identity.email!==approved.email)return oauthResult(env,app,'account');
    const secret=await encryptRefresh(env,j.refresh_token,identity.id);
    // Only commit after verification + encryption, leaving old connection intact on errors.
    const saved=await run(env,`INSERT INTO eg_user_drive_connection(owner_sub,email,iv,ciphertext,connected_at)
      SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM eg_organizers WHERE google_sub=? AND email=? AND enabled=1 AND email<>?)
      ON CONFLICT(owner_sub) DO UPDATE SET email=excluded.email,iv=excluded.iv,ciphertext=excluded.ciphertext,connected_at=excluded.connected_at`,identity.id,identity.email,secret.iv,secret.ciphertext,new Date().toISOString(),identity.id,identity.email,adminEmail(env));
    if(saved.meta.changes!==1)return oauthResult(env,app,'account');
    accessCache.delete(identity.id);
    return oauthResult(env,app,'connected');
  }catch(e){
    console.error('Owner Drive reconnect failed:',e?.name||'Error');
    return oauthResult(env,app,'failed');
  }
}
async function testDrive(env,u){
  const r=await drive(env,u.id,'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress),storageQuota(limit,usage)');
  const j=await r.json();
  const email=(j.user?.emailAddress||'').trim().toLowerCase();
  if(email!==u.email)fail(409,'Drive account does not match your sign-in. Reconnect the intended Google account.');
  const numeric=x=>typeof x==='string'&&/^\d+$/.test(x)?x:null;
  return {ok:true,email,limit_bytes:numeric(j.storageQuota?.limit),used_bytes:numeric(j.storageQuota?.usage)};
}
async function drive(env,sub,url,opts={}){
  const r=await http(url,{...opts,headers:{Authorization:'Bearer '+await googleAccess(env,sub),...opts.headers}});
  if(!r.ok){if(r.status===401)accessCache.delete(sub);if(r.status===404)fail(404,'The photo or folder is no longer available in Google Drive.');if(r.status===429)fail(429,'Google Drive is busy. Please try again.');fail(502,'Google Drive request failed. The organizer should check storage and authorization.');}
  return r;
}
async function createFolder(env,sub,title,id){
  const r=await drive(env,sub,'https://www.googleapis.com/drive/v3/files?fields=id',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Event Gallery – '+title+' ('+id.slice(0,8)+')',mimeType:'application/vnd.google-apps.folder',appProperties:{eventGalleryId:id}})});
  const j=await r.json();if(!j.id)fail(502,'Drive did not return a folder ID.');return j.id;
}
function photoType(b){
  if(b.length>=4&&b[0]===255&&b[1]===216&&b[2]===255)return 'image/jpeg';
  if(b.length>=8&&[137,80,78,71,13,10,26,10].every((v,i)=>b[i]===v))return 'image/png';
  const ascii=(i,n)=>String.fromCharCode(...b.subarray(i,i+n));
  if(b.length>=12&&ascii(0,4)==='RIFF'&&ascii(8,4)==='WEBP')return 'image/webp';
  if(b.length>=12&&ascii(4,4)==='ftyp'){
    const brand=ascii(8,4);
    if(['heic','heix','hevc','hevx'].includes(brand))return 'image/heic';
    if(['mif1','msf1'].includes(brand)){for(let i=16;i+4<=Math.min(b.length,64);i+=4){if(['heic','heix','hevc','hevx','mif1','msf1'].includes(ascii(i,4)))return 'image/heif';}}
  }
  return null;
}
const ext={'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp','image/heic':'.heic','image/heif':'.heif'};
function safeName(raw,mime){
  let n='';try{n=decodeURIComponent(raw||'');}catch{}
  n=n.replace(/[\x00-\x1f\x7f/\\<>:"|?*]/g,'_').trim();
  n=Array.from(n.replace(/\.[^.]*$/,'')).slice(0,160).join('').trim()||'photo';
  return n+ext[mime];
}
// Single SQLite write statement atomically checks limits and reserves capacity.
// Pending rows count towards quota; this prevents concurrent guests overbooking.
const RESERVE_SQL = `INSERT INTO eg_photos(id,event_id,name,mime,size_bytes)
SELECT ?,e.id,?,?,? FROM eg_events e
WHERE e.event_key=? AND e.active=1
AND EXISTS(SELECT 1 FROM eg_organizers u WHERE u.google_sub=e.owner_id AND u.enabled=1)
AND (SELECT count(*) FROM eg_photos p WHERE p.event_id=e.id)<500
AND (SELECT coalesce(sum(p.size_bytes),0) FROM eg_photos p WHERE p.event_id=e.id)+?<=2147483648
AND (SELECT count(*) FROM eg_photos p WHERE p.event_id=e.id AND p.created_at>strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 minute'))<30`;
async function uploadPhoto(req,env){
  const k=req.headers.get('x-event-key')||'',e=await guestEvent(env,k);
  const b=await readBytes(req,MAX_BYTES);
  const mime=photoType(b);if(!mime)fail(415,'Choose a JPEG, PNG, WebP or HEIC photo.');
  const name=safeName(req.headers.get('x-file-name'),mime),id=crypto.randomUUID();
  const reserve=await run(env,RESERVE_SQL,id,name,mime,b.length,k,b.length);
  if(reserve.meta.changes!==1){
    await guestEvent(env,k);
    fail(429,'Event storage or upload-rate limit reached. Try again in a minute or contact the organizer.');
  }
  let started=false;
  try{
    const start=await drive(env,e.owner_id,'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,size,mimeType',{method:'POST',headers:{'Content-Type':'application/json','X-Upload-Content-Type':mime,'X-Upload-Content-Length':String(b.length)},body:JSON.stringify({name,parents:[e.drive_folder_id],mimeType:mime,appProperties:{eventGalleryPhoto:id}})});
    const loc=start.headers.get('location');
    if(!loc||new URL(loc).origin!=='https://www.googleapis.com')fail(502,'Google Drive returned an invalid upload session.');
    started=true;
    const finish=await drive(env,e.owner_id,loc,{method:'PUT',headers:{'Content-Type':mime,'Content-Range':'bytes 0-'+(b.length-1)+'/'+b.length},body:b});
    const item=await finish.json();if(!item.id)fail(502,'Google Drive did not confirm the upload.');
    const saved=await run(env,'UPDATE eg_photos SET drive_file_id=? WHERE id=? AND drive_file_id IS NULL',item.id,id);
    if(saved.meta.changes!==1)fail(502,'Photo metadata could not be saved. Contact the organizer.');
    return {id,name,mime,size_bytes:b.length};
  }catch(err){
    if(!started)await run(env,'DELETE FROM eg_photos WHERE id=? AND drive_file_id IS NULL',id).catch(()=>{});
    throw err;
  }
}
const publicEvent=e=>({title:e.title,kind:e.kind,event_date:e.event_date});
async function photoList(env,e){
  const photos=await all(env,'SELECT id,name,mime,size_bytes,created_at FROM eg_photos WHERE event_id=? AND drive_file_id IS NOT NULL ORDER BY created_at DESC LIMIT 500',e.id);
  return {event:publicEvent(e),photos};
}
async function download(env,p){
  const e=await guestEvent(env,p.key);if(typeof p.id!=='string'||!uuid.test(p.id))fail(404,'Photo unavailable.');
  const photo=await one(env,'SELECT * FROM eg_photos WHERE id=? AND event_id=? AND drive_file_id IS NOT NULL',p.id,e.id);
  if(!photo)fail(404,'Photo unavailable.');
  const r=await drive(env,e.owner_id,'https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(photo.drive_file_id)+'?alt=media');
  return new Response(r.body,{headers:{...headers(env),'Content-Type':photo.mime,'Content-Disposition':'attachment; filename*=UTF-8\'\''+encodeURIComponent(photo.name)}});
}
function validDate(s){if(s===null||s==='')return null;if(typeof s!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(s))fail(400,'Invalid date.');const d=new Date(s+'T00:00:00Z');if(isNaN(d.getTime())||d.toISOString().slice(0,10)!==s)fail(400,'Invalid date.');return s;}
async function adminOp(req,env,op,p){
  const u=await organizer(req,env);
  if(op==='dashboard'){
    if(u.role==='admin')return {user:u,events:[],drive:null};
    const events=(await all(env,'SELECT * FROM eg_events WHERE owner_id=? ORDER BY created_at DESC LIMIT 200',u.id)).map(boolEvent);
    return {user:u,events,drive:await driveStatus(env,u)};
  }
  if(op.startsWith('admin-')){
    if(u.role!=='admin')fail(403,'Administrator access only.');
    if(op==='admin-list'){
      const offset=Number(p.offset||0),search=typeof p.search==='string'?p.search.trim().toLowerCase():'';
      if(!Number.isSafeInteger(offset)||offset<0||offset>1000000||search.length>254)fail(400,'Invalid search or page.');
      const metrics=await one(env,`SELECT count(*) AS registered,coalesce(sum(CASE WHEN enabled=0 THEN 1 ELSE 0 END),0) AS suspended,
        (SELECT count(*) FROM eg_events) AS events,(SELECT count(*) FROM eg_photos WHERE drive_file_id IS NOT NULL) AS photos FROM eg_organizers`);
      const matched=await one(env,'SELECT count(*) AS total FROM eg_organizers WHERE instr(email,?)>0',search);
      const users=await all(env,`SELECT u.email,u.enabled,u.created_at,
        CASE WHEN u.email=? THEN 'admin' ELSE 'organizer' END AS role,
        EXISTS(SELECT 1 FROM eg_user_drive_connection d WHERE d.owner_sub=u.google_sub) AS connected,
        (SELECT count(*) FROM eg_events e WHERE e.owner_id=u.google_sub) AS event_count
        FROM eg_organizers u WHERE instr(u.email,?)>0 ORDER BY u.created_at DESC,u.email LIMIT 50 OFFSET ?`,adminEmail(env),search,offset);
      return {metrics,users,registration:await registration(env),matched:matched.total,offset};
    }
    if(op==='admin-registration'){
      if(typeof p.enabled!=='boolean')fail(400,'Choose a registration status.');
      await run(env,'UPDATE eg_app_settings SET registration=? WHERE id=1',p.enabled?1:0);
      return {ok:true};
    }
    if(op==='admin-user'){
      if(typeof p.email!=='string'||p.email.length>254||typeof p.enabled!=='boolean')fail(400,'Invalid account.');
      if(p.email===adminEmail(env))fail(403,'Administrator is protected.');
      const result=await run(env,'UPDATE eg_organizers SET enabled=? WHERE email=? AND email<>?',p.enabled?1:0,p.email,adminEmail(env));
      if(result.meta.changes!==1)fail(404,'Account not found.');
      return {ok:true};
    }
    fail(404,'Unknown admin action.');
  }
  if(u.role==='admin')fail(403,'Use your personal account to manage events and Drive.');
  if(op==='create'){
    const title=typeof p.title==='string'?p.title.trim():'';if(!title||title.length>100||!types.includes(p.kind))fail(400,'Enter a valid event name and type.');
    const date=validDate(p.event_date||null),id=crypto.randomUUID(),k=token();
    const folder=await createFolder(env,u.id,title,id);
    await run(env,'INSERT INTO eg_events(id,owner_id,owner_email,title,kind,event_date,drive_folder_id,event_key) VALUES(?,?,?,?,?,?,?,?)',id,u.id,u.email,title,p.kind,date,folder,k);
    return {event:boolEvent(await getEvent(env,id,u))};
  }
  if(op==='toggle'||op==='rotate'){
    const e=await getEvent(env,p.id,u);
    if(op==='rotate')await run(env,'UPDATE eg_events SET event_key=? WHERE id=?',token(),e.id);
    else{if(typeof p.active!=='boolean')fail(400,'Invalid event status.');await run(env,'UPDATE eg_events SET active=? WHERE id=?',p.active?1:0,e.id);}
    return {event:boolEvent(await getEvent(env,e.id,u))};
  }
  if(op==='drive-start')return startDriveOAuth(req,env,u);
  if(op==='drive-test')return testDrive(env,u);
  if(op==='organizer-add'||op==='organizer-toggle')fail(403,'Use the administrator user management panel.');
  fail(404,'Unknown operation.');
}
export default {
  async fetch(req,env){
    const origin=req.headers.get('origin');if(origin&&origin!==env.APP_ORIGIN)return json(env,{error:'Origin is not authorized.'},403);
    if(req.method==='OPTIONS')return new Response(null,{status:204,headers:headers(env)});
    if(req.method==='GET'&&new URL(req.url).pathname==='/')return json(env,{service:'Event Gallery',status:'online',build:BUILD});
    if(req.method==='GET'&&new URL(req.url).pathname==='/oauth/callback'){
      try{return await finishDriveOAuth(req,env);}catch(e){console.error('Drive callback failed:',e?.name||'Error');return json(env,{error:'Drive connection could not be completed. Return to Event Gallery and retry.'},502);}
    }
    if(req.method!=='POST')return json(env,{error:'Use POST.'},405);
    try{
      const op=new URL(req.url).searchParams.get('op');
      if(op==='upload')return json(env,await uploadPhoto(req,env),201);
      const p=await input(req);
      if(op==='gallery')return json(env,await photoList(env,await guestEvent(env,p.key)));
      if(op==='download')return await download(env,p);
      if(['dashboard','create','toggle','rotate','organizer-add','organizer-toggle','drive-start','drive-test','admin-list','admin-registration','admin-user'].includes(op))return json(env,await adminOp(req,env,op,p));
      fail(404,'Unknown operation.');
    }catch(e){
      if(e instanceof Fault)return json(env,{error:e.message},e.status);
      console.error('Event Gallery request failed:', e?.name || 'Error', e?.message || 'Unknown error');
      return json(env,{error:'The request could not be completed. Please try again.'},502);
    }
  }
};
