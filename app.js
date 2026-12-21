(function(){
'use strict';
const $=s=>document.querySelector(s),app=$('#app'),dialog=$('#dialog'),dbody=$('#dialog-body'),cfg=window.EVENT_GALLERY_CONFIG||{};
const h=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const kinds=['Trip','Wedding','Birthday','Family function','Other'],kindIcons={'Trip':'🌴','Wedding':'💐','Birthday':'🎂','Family function':'🏡','Other':'📷'},colors={'Trip':'#e3eee0','Wedding':'#f1e4e6','Birthday':'#fae9d1','Family function':'#e4e9f6','Other':'#e9e3f3'};
const keyRe=/^[a-f0-9]{64}$/,apiUrl=String(cfg.workerUrl||'').replace(/\/$/,'');
const configured=/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(apiUrl);
const googleConfigured=/^[a-z0-9-]+\.apps\.googleusercontent\.com$/i.test(cfg.googleClientId||'');
const sessionKey='event-gallery-google-session-v1';
const base=()=>{const u=new URL(location.href);u.search='';u.hash='';return u.href;};
const link=k=>base()+'#event='+k;
const key=new URLSearchParams(location.hash.slice(1)).get('event');
const brand=()=>'<a class="brand" href="'+h(base())+'"><img src="favicon.svg" alt=""><span>Event Gallery<small>One event. One QR.</small></span></a>';
const button=(label,action,cls='',id='')=>'<button type="button" class="btn '+cls+'" data-action="'+h(action)+'"'+(id?' data-id="'+h(id)+'"':'')+'>'+h(label)+'</button>';
const date=s=>s?new Date(s+'T12:00:00').toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'}):'Date not set';
const size=n=>n>=1048576?(n/1048576).toFixed(1)+' MB':Math.max(1,Math.round(n/1024))+' KB';
let session=null,googleLoader=null,data=null,page='events',filter='',kindFilter='',busy=false,toastTimer,epoch=0,guestData=null,progress=[],previewUrl=null;
function toast(msg){const t=$('#toast');t.textContent=msg;t.classList.add('visible');clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.classList.remove('visible'),4200);}
function showDialog(title,inner){dbody.innerHTML='<div class="dialog-head"><h2 id="dialog-title">'+h(title)+'</h2>'+button('Close','close','sm')+'</div>'+inner;if(!dialog.open)dialog.showModal();}
function close(){if(dialog.open)dialog.close();}
dialog.addEventListener('close',()=>{if(previewUrl){URL.revokeObjectURL(previewUrl);previewUrl=null;}dbody.textContent='';});
function errorBox(msg){return '<div class="notice error" role="alert">'+h(msg)+'</div>';}
function forgetSession(){session=null;data=null;epoch++;try{sessionStorage.removeItem(sessionKey);}catch{}close();}
function rememberSession(credential){session=credential;try{sessionStorage.setItem(sessionKey,credential);}catch{}}
async function request(op,body={},opts={}){
  const auth={};
  if(opts.admin){if(!session)throw Error('Sign in first.');auth.Authorization='Bearer '+session;}
  const r=await fetch(apiUrl+'/?op='+encodeURIComponent(op),{method:'POST',credentials:'omit',headers:{...auth,'Content-Type':opts.raw?'application/octet-stream':'application/json',...opts.headers},body:opts.raw||JSON.stringify(body)});
  if(!r.ok){const j=await r.json().catch(()=>({}));const e=new Error(j.error||j.message||'Request failed ('+r.status+').');e.status=r.status;if(opts.admin&&r.status===401){forgetSession();authScreen(e.message);}throw e;}
  return opts.blob?r.blob():r.json();
}
function loadGoogle(){
  if(window.google?.accounts?.id)return Promise.resolve();
  if(!googleLoader)googleLoader=new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src='https://accounts.google.com/gsi/client';script.async=true;
    script.onload=()=>window.google?.accounts?.id?resolve():reject(Error('Google sign-in did not load.'));
    script.onerror=()=>reject(Error('Google sign-in could not load. Check your connection or browser settings.'));
    document.head.appendChild(script);
  }).catch(err=>{googleLoader=null;throw err;});
  return googleLoader;
}
async function googleButton(){
  const target=$('#google-signin');if(!target)return;
  try{
    await loadGoogle();if(!target.isConnected)return;
    google.accounts.id.initialize({client_id:cfg.googleClientId,auto_select:false,callback:result=>{
      if(!result?.credential){authScreen('Google sign-in did not return a credential.');return;}
      rememberSession(result.credential);loadDashboard();
    }});
    target.textContent='';google.accounts.id.renderButton(target,{theme:'outline',size:'large',shape:'rectangular',text:'signin_with',width:Math.min(320,Math.max(200,target.clientWidth||300))});
  }catch(e){if(target.isConnected)target.textContent=e.message;}
}
function authScreen(message='',setup=false){
  setup=setup||!configured||!googleConfigured;
  app.innerHTML='<main class="auth-screen"><div class="auth">'+brand()+'<div class="auth-card"><h1>'+ (setup?'Finish setting up Event Gallery':'Organizer sign in')+'</h1><p>'+(setup?'Connect Cloudflare Workers, D1 and Google sign-in to enable event creation and photo sharing.':'Create event folders, share QR codes and manage access.')+'</p>'+(message?errorBox(message):'')+(setup?'<p class="small">Set your Worker URL and public Google OAuth client ID in <strong>config.js</strong>, then follow the setup guide.</p>':'<div id="google-signin">Loading Google sign-in…</div><p class="small">Use an approved Gmail or Google Workspace account. Guests do not need an account.</p>')+'</div></div></main>';
  if(!setup)googleButton();
}
function layout(main){
  const user=data.user;
  app.innerHTML='<div class="shell"><aside>'+brand()+'<nav><button class="'+(page==='events'?'active':'')+'" data-action="events">▦ &nbsp; Events</button>'+(user.role==='owner'?'<button class="'+(page==='organizers'?'active':'')+'" data-action="organizers">♙ &nbsp; Organizers</button>':'')+'</nav><div class="bottom"><div><strong>'+h(user.role==='owner'?'App owner':'Organizer')+'</strong><p class="small">'+h(user.email)+'</p></div><button data-action="signout">↪ &nbsp; Sign out</button></div></aside><main class="main">'+main+'</main></div>';
}
function eventCard(e){
  const label=e.active?'Active':'Closed';
  return '<article class="event"><div class="event-stripe" style="--tile:'+colors[e.kind]+'"><div class="kind"><div class="event-symbol" aria-hidden="true">'+kindIcons[e.kind]+'</div>'+h(e.kind)+'</div><span class="badge '+(e.active?'active':'closed')+'">'+label+'</span></div><div class="event-body"><h2>'+h(e.title)+'</h2><p class="small muted">'+h(date(e.event_date))+'</p>'+(data.user.role==='owner'?'<p class="small muted">Organizer: '+h(e.owner_email)+'</p>':'')+'<div class="event-actions">'+button('QR code','qr','primary sm',e.id)+button('Gallery','gallery','sm',e.id)+button(e.active?'Close event':'Reopen','toggle','sm',e.id)+'<a class="btn sm" href="https://drive.google.com/drive/folders/'+encodeURIComponent(e.drive_folder_id)+'" target="_blank" rel="noopener noreferrer">Drive folder ↗</a></div></div></article>';
}
function eventResults(){
  const el=$('#event-results');if(!el)return;
  const matches=data.events.filter(e=>(!kindFilter||e.kind===kindFilter)&&e.title.toLowerCase().includes(filter.toLowerCase()));
  el.innerHTML=matches.length?'<div class="event-grid">'+matches.map(eventCard).join('')+'</div>':'<div class="empty"><div class="event-symbol">📷</div><h2>'+(data.events.length?'No matching events':'Create your first event')+'</h2><p class="muted">'+(data.events.length?'Try a different search or event type.':'Set up an event to create its own Google Drive folder and QR code.')+'</p>'+(data.events.length?'':button('Create event','create','primary'))+'</div>';
}
function dashboard(){
  if(!data)return;
  if(page==='organizers'){
    layout('<header class="top"><div><h1>Organizers</h1><p class="muted">Manage who can create and control events.</p></div>'+button('+ Add organizer','add-organizer','primary')+'</header><div class="notice">Approved organizers sign in with their Gmail or Google Workspace account. Disabling an organizer does not close their existing event links.</div><div class="table-card">'+data.organizers.map(u=>'<div class="user-row"><div class="meta"><strong>'+h(u.email)+'</strong><p class="small muted">'+h(u.role==='owner'?'App owner':'Organizer')+'</p></div><span class="badge '+(u.enabled?'active':'closed')+'">'+(u.enabled?'Enabled':'Disabled')+'</span>'+(u.role==='owner'?'':button(u.enabled?'Disable':'Enable','organizer-toggle','sm',u.email))+'</div>').join('')+'</div>');return;
  }
  const n=data.events.length,active=data.events.filter(e=>e.active).length;
  layout('<header class="top"><div><h1>Your events</h1><p class="muted">Create and share photo folders with a unique QR code.</p></div>'+button('+ New event','create','primary')+'</header><div class="stats"><div class="stat"><span class="small muted">Total events</span><strong>'+n+'</strong></div><div class="stat"><span class="small muted">Active events</span><strong>'+active+'</strong></div><div class="stat"><span class="small muted">Closed events</span><strong>'+(n-active)+'</strong></div></div><div class="section-head"><h2>Event folders</h2>'+button('Refresh','refresh','sm')+'</div><div class="filters"><label class="visually-hidden" for="event-search">Search events</label><input id="event-search" placeholder="Search by event name" value="'+h(filter)+'"><label class="visually-hidden" for="kind-filter">Event type</label><select id="kind-filter" style="width:auto"><option value="">All types</option>'+kinds.map(k=>'<option'+(kindFilter===k?' selected':'')+'>'+h(k)+'</option>').join('')+'</select></div><div id="event-results"></div>');
  eventResults();
}
async function loadDashboard(showLoading=true){
  const me=++epoch;if(showLoading)app.innerHTML='<div class="loader">Loading organizer workspace…</div>';
  try{const result=await request('dashboard',{}, {admin:true});if(me!==epoch||!session)return;data=result;if(page==='organizers'&&data.user.role!=='owner')page='events';dashboard();}
  catch(e){if(me!==epoch)return;if(e.status===403){forgetSession();authScreen(e.message);return;}data=null;app.innerHTML='<main class="auth-screen"><div class="auth">'+brand()+'<div class="auth-card"><h1>Organizer access</h1>'+errorBox(e.message)+button('Retry','refresh','primary')+button('Sign out','signout')+'</div></div></main>';}
}
function createModal(){
  showDialog('Create new event','<p class="muted">A private Google Drive folder and a unique guest QR will be created automatically.</p><form id="create-form" class="form-grid"><label>Event name<input name="title" maxlength="100" placeholder="e.g. Goa trip 2027" required></label><label>Event type<select name="kind">'+kinds.map(k=>'<option>'+h(k)+'</option>').join('')+'</select></label><label>Event date (optional)<input name="date" type="date"></label><div class="notice small">Anyone holding the QR or link can upload and download photos until you close the event.</div><div id="form-error"></div><div class="dialog-actions">'+button('Cancel','close')+'<button type="submit" class="btn primary">Create folder & QR</button></div></form>');
}
function drawQr(el,url){
  if(!window.EventQRCode)throw Error('QR generator unavailable.');
  const q=new EventQRCode(-1,0);q.addData(url);q.make();const n=q.getModuleCount(),moduleSize=10,quiet=4;
  el.width=el.height=(n+quiet*2)*moduleSize;
  const c=el.getContext('2d');c.fillStyle='#fff';c.fillRect(0,0,el.width,el.height);c.fillStyle='#101b16';
  for(let y=0;y<n;y++)for(let x=0;x<n;x++)if(q.isDark(y,x))c.fillRect((x+quiet)*moduleSize,(y+quiet)*moduleSize,moduleSize,moduleSize);
}
function qrModal(e){
  const url=link(e.event_key);
  showDialog(e.title+' · Share QR','<p class="muted">'+(e.active?'Scan the QR to open this event’s photo folder.':'This event is closed. Reopen it before guests can access the folder.')+'</p><div class="qr-wrap"><canvas id="qr-canvas" aria-label="QR code for '+h(e.title)+'"></canvas><strong>'+h(e.title)+'</strong><span class="small muted">'+h(e.kind)+' · '+h(date(e.event_date))+'</span></div><label>Guest link<div class="link-field"><input id="share-link" readonly value="'+h(url)+'">'+button('Copy','copy-link','sm')+'</div></label><div class="dialog-actions">'+button('Replace QR','rotate','danger sm',e.id)+button('Download PNG','download-qr','primary')+'</div><p class="small muted">Keep the link with your intended group. Anyone who receives it can access this event.</p>');
  drawQr($('#qr-canvas'),url);
}
function getEvent(id){return data?.events.find(e=>e.id===id);}
function saveFile(blob,name){const u=URL.createObjectURL(blob),a=document.createElement('a');a.href=u;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),10000);}
function guestShell(content){app.innerHTML='<div class="guest"><header class="guest-header">'+brand()+'</header><main class="main">'+content+'</main></div>';}
function renderGuest(error=''){
  if(!guestData){guestShell('<div class="empty"><div class="event-symbol">📷</div><h2>Event unavailable</h2><p class="muted">'+h(error||'Ask the organizer for an active event link.')+'</p>'+button('Try again','guest-refresh','primary')+'</div>');return;}
  const e=guestData.event,photos=guestData.photos;
  guestShell('<section class="guest-hero"><div class="kind">'+h(kindIcons[e.kind]||'📷')+' '+h(e.kind)+' · '+h(date(e.event_date))+'</div><h1>'+h(e.title)+'</h1><p>Share your photos with the group. Download the moments you want to keep.</p></section>'+(error?errorBox(error):'')+'<section class="upload-panel"><h2>Contribute your photos</h2><p class="muted small">JPEG, PNG, WebP or HEIC · up to 10 MB each · original files, no compression.</p><input type="file" id="photo-input" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif" multiple hidden><button class="btn primary" data-action="choose"'+(busy?' disabled':'')+'>＋ Select photos</button><p class="small muted">Only upload photos you have permission to share.</p><div class="progress-list" id="progress-list"></div></section><div class="section-head"><h2>Event photos ('+photos.length+')</h2>'+button('Refresh','guest-refresh','sm')+'</div>'+(photos.length?'<div class="photo-grid">'+photos.map(p=>'<article class="photo"><button type="button" class="photo-face" data-action="preview" data-id="'+h(p.id)+'" aria-label="Preview '+h(p.name)+'">▧</button><div class="photo-info"><strong>'+h(p.name)+'</strong><span class="small muted">'+h(size(p.size_bytes))+'</span>'+button('Download','download','sm',p.id)+'</div></article>').join('')+'</div>':'<div class="empty"><div class="event-symbol">📷</div><h2>No photos yet</h2><p class="muted">Be the first to contribute.</p></div>'));
  paintProgress();
}
function paintProgress(){const el=$('#progress-list');if(el)el.innerHTML=progress.map(p=>'<div class="progress-line '+(p.status==='Complete'?'good':p.failed?'bad':'')+'">'+h(p.name)+' — '+h(p.status)+'</div>').join('');}
async function loadGuest(){
  try{if(!keyRe.test(key||''))throw Error('Invalid event QR or link.');guestData=await request('gallery',{key});renderGuest();}
  catch(e){guestData=null;renderGuest(e.message);}
}
async function upload(files){
  if(busy||!files.length)return;
  busy=true;progress=[];const chosen=Array.from(files).slice(0,50);if(files.length>50)toast('Only the first 50 files are queued. Upload the rest in another batch.');
  renderGuest();for(const f of chosen){
    const p={name:f.name,status:'Queued'};progress.push(p);
    if(f.size<1||f.size>10485760){p.status='Skipped — maximum 10 MB per photo';p.failed=true;paintProgress();continue;}
    try{p.status='Uploading…';paintProgress();await request('upload',{}, {raw:f,headers:{'x-event-key':key,'x-file-name':encodeURIComponent(f.name)}});p.status='Complete';}
    catch(e){p.failed=true;p.status=e.message;}paintProgress();
  }
  busy=false;await loadGuest();
}
async function getPhoto(id,preview=false){
  const p=guestData?.photos.find(x=>x.id===id);if(!p)return;
  try{if(preview){showDialog(p.name,'<p class="loader" id="preview-status">Loading photo…</p>');}
    const b=await request('download',{key,id},{blob:true});
    if(preview){if(!dialog.open||!$('#preview-status'))return;previewUrl=URL.createObjectURL(b);$('#preview-status').outerHTML='<img class="preview-image" src="'+h(previewUrl)+'" alt="'+h(p.name)+'"><p class="small muted">If your device cannot display this format, download the original file.</p>'+button('Download original','download','primary',id);}
    else saveFile(b,p.name);
  }catch(e){if(preview&&dialog.open){const t=$('#preview-status');if(t)t.textContent=e.message;}else toast(e.message);}
}
app.addEventListener('input',e=>{if(e.target.id==='event-search'){filter=e.target.value;eventResults();}});
app.addEventListener('change',e=>{if(e.target.id==='kind-filter'){kindFilter=e.target.value;eventResults();}if(e.target.id==='photo-input')upload(e.target.files);});
document.addEventListener('submit',async e=>{
  if(!['create-form','organizer-form'].includes(e.target.id))return;
  e.preventDefault();const form=e.target,fields=new FormData(form),submit=form.querySelector('[type=submit]');submit.disabled=true;const old=submit.textContent;submit.textContent='Please wait…';
  try{
    if(form.id==='create-form'){const r=await request('create',{title:fields.get('title'),kind:fields.get('kind'),event_date:fields.get('date')||null},{admin:true});close();await loadDashboard(false);qrModal(r.event);toast('Event folder created.');return;}
    await request('organizer-add',{email:fields.get('email')},{admin:true});close();await loadDashboard(false);toast('Organizer approved.');
  }catch(err){const t=$('#form-error');if(t)t.innerHTML=errorBox(err.message);else toast(err.message);}
  finally{if(submit.isConnected){submit.disabled=false;submit.textContent=old;}}
});
document.addEventListener('click',async e=>{
  const b=e.target.closest('[data-action]');if(!b)return;const a=b.dataset.action,id=b.dataset.id,ev=getEvent(id);if(b.disabled)return;
  try{
    if(a==='close'){close();return;}
    if(a==='events'||a==='organizers'){page=a;dashboard();return;}
    if(a==='refresh'){await loadDashboard();return;}
    if(a==='signout'){try{window.google?.accounts?.id?.disableAutoSelect();}catch{}forgetSession();authScreen();return;}
    if(a==='create'){createModal();return;}
    if(a==='qr'&&ev){qrModal(ev);return;}
    if(a==='gallery'&&ev){window.open(link(ev.event_key),'_blank','noopener');return;}
    if(a==='copy-link'){const url=$('#share-link').value;try{await navigator.clipboard.writeText(url);toast('Event link copied.');}catch{$('#share-link').select();toast('Select and copy the event link.');}return;}
    if(a==='download-qr'){$('#qr-canvas').toBlob(blob=>{if(blob)saveFile(blob,'event-gallery-qr.png');});return;}
    if(a==='toggle'&&ev){if(!confirm(ev.active?'Close this event? Its QR link will stop working.':'Reopen this event using the existing QR?'))return;b.disabled=true;await request('toggle',{id,active:!ev.active},{admin:true});await loadDashboard(false);toast(ev.active?'Event closed.':'Event reopened.');return;}
    if(a==='rotate'&&ev){if(!confirm('Replace the QR? All previous links will stop working.'))return;b.disabled=true;const r=await request('rotate',{id},{admin:true});await loadDashboard(false);qrModal(r.event);toast('New QR created.');return;}
    if(a==='add-organizer'){showDialog('Approve organizer','<p class="muted">Approve a Gmail or Google Workspace email. The organizer can then sign in using that Google account and manage their own events.</p><form class="form-grid" id="organizer-form"><label>Email<input type="email" name="email" required></label><div id="form-error"></div><button type="submit" class="btn primary">Approve organizer</button></form>');return;}
    if(a==='organizer-toggle'){const u=data.organizers.find(x=>x.email===id);if(!u)return;if(!confirm((u.enabled?'Disable ':'Enable ')+u.email+'?'))return;b.disabled=true;await request('organizer-toggle',{email:id,enabled:!u.enabled},{admin:true});await loadDashboard(false);return;}
    if(a==='guest-refresh'){if(!busy)await loadGuest();return;}
    if(a==='choose'){$('#photo-input').click();return;}
    if(a==='download'||a==='preview'){b.disabled=true;await getPhoto(id,a==='preview');return;}
  }catch(err){toast(err.message);}finally{if(b.isConnected)b.disabled=false;}
});
async function init(){
  if(!configured){if(key!==null)guestShell('<div class="empty"><h2>Gallery not configured</h2><p>Contact your event organizer.</p></div>');else authScreen('',true);return;}
  if(key!==null){guestShell('<p class="loader">Opening event gallery…</p>');await loadGuest();return;}
  if(!googleConfigured){authScreen('',true);return;}
  try{session=sessionStorage.getItem(sessionKey);}catch{}
  if(session)await loadDashboard();else authScreen();
}
window.addEventListener('hashchange',()=>location.reload());
init().catch(e=>authScreen(e.message,true));
})();
