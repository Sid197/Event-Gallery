// Event Gallery — Cloudflare Worker. D1 and Drive access exist only on the server.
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
const http = (url,opts={}) => fetch(url,{...opts,signal:AbortSignal.timeout(90000),redirect:'error'});
const stmt=(env,q,...params)=>required(env,'DB').prepare(q).bind(...params);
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
async function googleIdentity(env,raw){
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
  const key=await getGoogleKey(head.kid);
  const ok=await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,sig,new TextEncoder().encode(pieces[0]+'.'+pieces[1]));
  if(!ok)fail(401,'Invalid Google sign-in.');
  const email=typeof payload.email==='string'?payload.email.trim().toLowerCase():'';
  if(payload.email_verified!==true||!email||email.length>254||(!email.endsWith('@gmail.com')&&!(typeof payload.hd==='string'&&payload.hd)))
    fail(403,'Use a verified Gmail or Google Workspace account.');
  return {id:payload.sub,email};
}
async function organizer(req,env){
  const a=req.headers.get('authorization')||'';
  if(!a.startsWith('Bearer '))fail(401,'Organizer sign-in required.');
  const u=await googleIdentity(env,a.slice(7));
  // Atomically bind an approved email to Google's stable subject on first sign-in.
  await run(env,'UPDATE eg_organizers SET google_sub=? WHERE email=? AND google_sub IS NULL AND enabled=1',u.id,u.email);
  const role=await one(env,'SELECT role FROM eg_organizers WHERE email=? AND google_sub=? AND enabled=1',u.email,u.id);
  if(!role)fail(403,'This Google account is not an approved organizer.');
  return {...u,role:role.role};
}
async function getEvent(env,id,user){
  if(typeof id!=='string'||!uuid.test(id))fail(400,'Invalid event.');
  const e=await one(env,'SELECT * FROM eg_events WHERE id=? AND (?=\'owner\' OR owner_id=?)',id,user.role,user.id);
  if(!e)fail(404,'Event not found.');return e;
}
async function guestEvent(env,k){
  if(typeof k!=='string'||!keyRe.test(k))fail(404,'This event link is invalid.');
  const e=await one(env,'SELECT * FROM eg_events WHERE event_key=? AND active=1',k);
  if(!e)fail(404,'This event is closed or the link has changed.');return e;
}

let accessCache=null;
async function googleAccess(env){
  const clientId=required(env,'GOOGLE_CLIENT_ID');
  if(accessCache&&accessCache.clientId===clientId&&accessCache.until>Date.now()+60000)return accessCache.value;
  const body=new URLSearchParams({client_id:clientId,client_secret:required(env,'GOOGLE_CLIENT_SECRET'),refresh_token:required(env,'GOOGLE_REFRESH_TOKEN'),grant_type:'refresh_token'});
  const r=await http('https://oauth2.googleapis.com/token',{method:'POST',body});
  if(!r.ok)fail(503,'Google Drive is not connected. The organizer must reconnect it.');
  const j=await r.json();if(!j.access_token)fail(503,'Google Drive authorization failed.');
  accessCache={clientId,value:j.access_token,until:Date.now()+(Number(j.expires_in)||3600)*1000};return accessCache.value;
}
async function drive(env,url,opts={}){
  const r=await http(url,{...opts,headers:{Authorization:'Bearer '+await googleAccess(env),...opts.headers}});
  if(!r.ok){if(r.status===401)accessCache=null;if(r.status===404)fail(404,'The photo or folder is no longer available in Google Drive.');if(r.status===429)fail(429,'Google Drive is busy. Please try again.');fail(502,'Google Drive request failed. The organizer should check storage and authorization.');}
  return r;
}
async function createFolder(env,title,id){
  const r=await drive(env,'https://www.googleapis.com/drive/v3/files?fields=id',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Event Gallery – '+title+' ('+id.slice(0,8)+')',mimeType:'application/vnd.google-apps.folder',appProperties:{eventGalleryId:id}})});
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
    const start=await drive(env,'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,size,mimeType',{method:'POST',headers:{'Content-Type':'application/json','X-Upload-Content-Type':mime,'X-Upload-Content-Length':String(b.length)},body:JSON.stringify({name,parents:[e.drive_folder_id],mimeType:mime,appProperties:{eventGalleryPhoto:id}})});
    const loc=start.headers.get('location');
    if(!loc||new URL(loc).origin!=='https://www.googleapis.com')fail(502,'Google Drive returned an invalid upload session.');
    started=true;
    const finish=await drive(env,loc,{method:'PUT',headers:{'Content-Type':mime,'Content-Range':'bytes 0-'+(b.length-1)+'/'+b.length},body:b});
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
  const r=await drive(env,'https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(photo.drive_file_id)+'?alt=media');
  return new Response(r.body,{headers:{...headers(env),'Content-Type':photo.mime,'Content-Disposition':'attachment; filename*=UTF-8\'\''+encodeURIComponent(photo.name)}});
}
function validDate(s){if(s===null||s==='')return null;if(typeof s!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(s))fail(400,'Invalid date.');const d=new Date(s+'T00:00:00Z');if(isNaN(d.getTime())||d.toISOString().slice(0,10)!==s)fail(400,'Invalid date.');return s;}
async function adminOp(req,env,op,p){
  const u=await organizer(req,env);
  if(op==='dashboard'){
    const events=(await all(env,"SELECT * FROM eg_events WHERE (?='owner' OR owner_id=?) ORDER BY created_at DESC LIMIT 200",u.role,u.id)).map(boolEvent);
    const organizers=u.role==='owner'?(await all(env,'SELECT email,role,enabled,created_at FROM eg_organizers ORDER BY created_at DESC LIMIT 200')).map(o=>({...o,enabled:!!o.enabled})):[];
    return {user:u,events,organizers};
  }
  if(op==='create'){
    const title=typeof p.title==='string'?p.title.trim():'';if(!title||title.length>100||!types.includes(p.kind))fail(400,'Enter a valid event name and type.');
    const date=validDate(p.event_date||null),id=crypto.randomUUID(),k=token();
    const folder=await createFolder(env,title,id);
    await run(env,'INSERT INTO eg_events(id,owner_id,owner_email,title,kind,event_date,drive_folder_id,event_key) VALUES(?,?,?,?,?,?,?,?)',id,u.id,u.email,title,p.kind,date,folder,k);
    return {event:boolEvent(await getEvent(env,id,u))};
  }
  if(op==='toggle'||op==='rotate'){
    const e=await getEvent(env,p.id,u);
    if(op==='rotate')await run(env,'UPDATE eg_events SET event_key=? WHERE id=?',token(),e.id);
    else{if(typeof p.active!=='boolean')fail(400,'Invalid event status.');await run(env,'UPDATE eg_events SET active=? WHERE id=?',p.active?1:0,e.id);}
    return {event:boolEvent(await getEvent(env,e.id,u))};
  }
  if(op==='organizer-add'||op==='organizer-toggle'){
    if(u.role!=='owner')fail(403,'Only the app owner can manage organizers.');
    const email=typeof p.email==='string'?p.email.toLowerCase().trim():'';
    if(email.length>254||!/^\S+@\S+\.\S+$/.test(email))fail(400,'Enter a valid email.');
    const existing=await one(env,'SELECT role FROM eg_organizers WHERE email=?',email);
    if(existing?.role==='owner')fail(403,'Owner access cannot be changed here.');
    if(op==='organizer-add'){
      if(existing)fail(409,'This email is already registered as an organizer.');
      await run(env,"INSERT INTO eg_organizers(email,role) VALUES(?,'organizer')",email);
    }else{
      if(!existing||typeof p.enabled!=='boolean')fail(400,'Invalid organizer.');
      await run(env,"UPDATE eg_organizers SET enabled=? WHERE email=? AND role='organizer'",p.enabled?1:0,email);
    }
    return {ok:true};
  }
  fail(404,'Unknown operation.');
}
export default {
  async fetch(req,env){
    const origin=req.headers.get('origin');if(origin&&origin!==env.APP_ORIGIN)return json(env,{error:'Origin is not authorized.'},403);
    if(req.method==='OPTIONS')return new Response(null,{status:204,headers:headers(env)});
    if(req.method==='GET'&&new URL(req.url).pathname==='/')return json(env,{service:'Event Gallery',status:'online'});
    if(req.method!=='POST')return json(env,{error:'Use POST.'},405);
    try{
      const op=new URL(req.url).searchParams.get('op');
      if(op==='upload')return json(env,await uploadPhoto(req,env),201);
      const p=await input(req);
      if(op==='gallery')return json(env,await photoList(env,await guestEvent(env,p.key)));
      if(op==='download')return await download(env,p);
      if(['dashboard','create','toggle','rotate','organizer-add','organizer-toggle'].includes(op))return json(env,await adminOp(req,env,op,p));
      fail(404,'Unknown operation.');
    }catch(e){
      if(e instanceof Fault)return json(env,{error:e.message},e.status);
      console.error('Event Gallery request failed:',e?.name||'Error');
      return json(env,{error:'The request could not be completed. Please try again.'},502);
    }
  }
};
