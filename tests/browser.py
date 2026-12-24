"""Local browser smoke test with mocked Cloudflare/Drive function.
Requires Python Playwright and Chromium. No live credentials required.
"""
import json, threading, tempfile, pathlib, datetime, base64, os, shutil
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from playwright.sync_api import sync_playwright
ROOT=pathlib.Path(__file__).resolve().parents[1]
class Handler(SimpleHTTPRequestHandler):
    def __init__(self,*a,**kw): super().__init__(*a,directory=str(ROOT),**kw)
    def log_message(self,*a): pass
server=ThreadingHTTPServer(('127.0.0.1',0), Handler)
threading.Thread(target=server.serve_forever,daemon=True).start()
url=f'http://127.0.0.1:{server.server_port}/'
events=[]; photos=[]; stored={}
user={'id':'u1','email':'owner@gmail.com','role':'organizer'}
mock_sdk="""window.google={accounts:{id:{initialize:opts=>window.gisCallback=opts.callback,renderButton:target=>{const b=document.createElement('button');b.textContent='Sign in with Google';b.addEventListener('click',()=>window.gisCallback({credential:'test-id-token'}));target.appendChild(b);},disableAutoSelect:()=>{}}}};"""
def intercept(route):
    req=route.request; op=req.url.split('?op=')[-1]
    if op=='upload':
        raw=req.post_data_buffer
        assert raw
        p={'id':f'photo-{len(photos)+1}','name':'picture.png','mime':'image/png','size_bytes':len(raw),'created_at':'2026-12-20'}
        photos.append(p); stored[p['id']]=raw
        route.fulfill(status=201,json=p); return
    p=req.post_data_json or {}
    if op=='dashboard': out={'user':user,'events':events,'drive':{'mode':'encrypted','email':user['email'],'reconnect_ready':True}}
    elif op=='admin-list': out={'metrics':{'registered':2,'suspended':0,'events':1,'photos':1},'users':[{'email':'organizer@gmail.com','enabled':1,'role':'organizer','connected':1,'event_count':1}],'registration':False,'matched':1,'offset':0}
    elif op=='drive-test': out={'email':user['email'],'used_bytes':1073741824,'limit_bytes':16106127360}
    elif op=='create':
        e={'id':f'e{len(events)+1}','owner_email':user['email'],'title':p['title'],'kind':p['kind'],'event_date':p['event_date'],'drive_folder_id':f'fake-folder-{len(events)+1}','event_key':str(len(events)+1)*64,'active':True}
        events.append(e);out={'event':e}
    elif op=='gallery':
        e=next((e for e in events if e['active'] and e['event_key']==p['key']),None)
        if not e:route.fulfill(status=404,json={'error':'This event is closed or the link has changed.'});return
        out={'event':{k:e[k] for k in ['title','kind','event_date']},'photos':photos}
    elif op=='download':
        route.fulfill(status=200,body=stored[p['id']],content_type='image/png');return
    elif op=='toggle':
        e=next(e for e in events if e['id']==p['id']);e['active']=p['active'];out={'event':e}
    elif op=='rotate':
        e=next(e for e in events if e['id']==p['id']);e['event_key']='f'*64;out={'event':e}
    else: raise AssertionError(op)
    route.fulfill(status=200,json=out)
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH') or shutil.which('chromium'),args=['--no-sandbox'])
    ctx=browser.new_context(viewport={'width':1440,'height':900},accept_downloads=True)
    ctx.route('https://accounts.google.com/gsi/client',lambda r:r.fulfill(status=200,body=mock_sdk,content_type='application/javascript'))
    ctx.route('**/config.js',lambda r:r.fulfill(status=200,body="window.EVENT_GALLERY_CONFIG={workerUrl:'https://test.example.workers.dev',googleClientId:'test.apps.googleusercontent.com'};",content_type='application/javascript'))
    ctx.route('https://test.example.workers.dev/**',intercept)
    page=ctx.new_page(); errors=[];page.on('pageerror',lambda err:errors.append(str(err)))
    page.goto(url);page.get_by_role('button',name='Sign in with Google').click();page.get_by_role('heading',name='Your events').wait_for()
    page.get_by_role('button',name='Settings').click();page.get_by_text('Organizer · Your events and Google Drive are private to your account.',exact=True).wait_for()
    assert page.get_by_role('button',name='Organizers').count()==0
    page.get_by_role('button',name='Test connection').click();page.get_by_text('Connection verified:',exact=False).wait_for()
    page.locator('[data-appearance=mode]').select_option('dark');page.locator('[data-appearance=palette]').select_option('ocean');
    assert page.locator('html').get_attribute('data-mode')=='dark'
    assert page.locator('html').get_attribute('data-palette')=='ocean'
    page.screenshot(path='/tmp/event-gallery-settings.png');page.reload();page.get_by_role('heading',name='Your events').wait_for()
    assert page.locator('html').get_attribute('data-mode')=='dark'
    assert page.locator('html').get_attribute('data-palette')=='ocean'
    page.get_by_role('button',name='+ New event').click();page.locator('[name=title]').fill('Goa Getaway');page.locator('[name=kind]').select_option('Trip');page.locator('[name=date]').fill('2027-01-15')
    page.get_by_role('button',name='Create folder & QR').click();page.locator('#qr-canvas').wait_for()
    assert page.locator('#qr-canvas').evaluate('(c)=>c.width>100 && c.toDataURL().length>100')
    guest_url=page.locator('#share-link').input_value();assert guest_url.endswith('#event='+'1'*64)
    with page.expect_download() as d:page.get_by_role('button',name='Download PNG').click()
    assert d.value.suggested_filename=='event-gallery-qr.png'
    page.screenshot(path='/tmp/event-gallery-qr.png');page.get_by_role('button',name='Close',exact=True).click()
    page.screenshot(path='/tmp/event-gallery-desktop.png')
    guest=ctx.new_page()
    guest.set_viewport_size({'width':390,'height':844});guest.on('pageerror',lambda err:errors.append(str(err)));guest.goto(guest_url);guest.get_by_role('heading',name='Goa Getaway').wait_for()
    png=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/rYQAAAAASUVORK5CYII=')
    guest.locator('#photo-input').set_input_files({'name':'picture.png','mimeType':'image/png','buffer':png})
    guest.get_by_text('picture.png',exact=True).wait_for();guest.get_by_role('button',name='Preview picture.png').click();guest.locator('.preview-image').wait_for();guest.get_by_role('button',name='Close',exact=True).click()
    with guest.expect_download() as d:guest.get_by_role('button',name='Download',exact=True).click()
    assert pathlib.Path(d.value.path()).read_bytes()==png
    assert guest.evaluate('document.documentElement.scrollWidth <= innerWidth')
    guest.screenshot(path='/tmp/event-gallery-mobile.png')
    page.on('dialog',lambda d:d.accept());page.get_by_role('button',name='Close event').click();page.get_by_role('button',name='Reopen',exact=True).wait_for()
    guest.get_by_role('button',name='Refresh',exact=True).click();guest.get_by_role('heading',name='Event unavailable').wait_for()
    page.get_by_role('button',name='Sign out').click()
    user.update({'id':'admin','email':'admin@gmail.com','role':'admin'})
    page.get_by_role('button',name='Sign in with Google').click()
    page.get_by_role('heading',name='User management').wait_for()
    page.get_by_text('organizer@gmail.com',exact=True).wait_for()
    assert page.get_by_role('button',name='+ New event').count()==0
    assert page.get_by_role('button',name='Enable registration').count()==1
    assert not errors, errors
    browser.close()
server.shutdown()
print('PASS desktop + mobile browser: sign-in, create event, unique QR canvas/PNG, guest upload, preview, byte-perfect download, close event, no horizontal overflow.')
