"""Verify the browser QR encoder creates a scannable event URL using libzbar."""
import ctypes as C, ctypes.util, json, subprocess, pathlib
root=pathlib.Path(__file__).resolve().parents[1]
url='https://sid197.github.io/Event-Gallery/#event='+'ab'*32
script="require('./vendor/qr.js');const q=new globalThis.EventQRCode(-1,0);q.addData("+json.dumps(url)+");q.make();console.log(JSON.stringify(q.modules));"
m=json.loads(subprocess.check_output(['node','-e',script],cwd=root))
scale,quiet=8,4
n=(len(m)+quiet*2)*scale
pixels=bytearray([255])*(n*n)
for y,row in enumerate(m):
    for x,dark in enumerate(row):
        if dark:
            for py in range((y+quiet)*scale,(y+quiet+1)*scale):
                pos=py*n+(x+quiet)*scale;pixels[pos:pos+scale]=b'\x00'*scale
lib=C.CDLL(ctypes.util.find_library('zbar') or 'libzbar.so.0')
def bind(name,restype,args):
    f=getattr(lib,name);f.restype=restype;f.argtypes=args;return f
P,U,I,L=C.c_void_p,C.c_uint,C.c_int,C.c_ulong
scanner=bind('zbar_image_scanner_create',P,[])();img=bind('zbar_image_create',P,[])()
bind('zbar_image_set_format',None,[P,L])(img,int.from_bytes(b'Y800','little'))
bind('zbar_image_set_size',None,[P,U,U])(img,n,n)
buf=(C.c_ubyte*len(pixels)).from_buffer(pixels)
bind('zbar_image_set_data',None,[P,P,L,P])(img,C.cast(buf,P),len(pixels),None)
assert bind('zbar_scan_image',I,[P,P])(scanner,img)>0
symbol=bind('zbar_image_first_symbol',P,[P])(img)
result=bind('zbar_symbol_get_data',C.c_char_p,[P])(symbol).decode()
assert result==url,(result,url)
bind('zbar_image_destroy',None,[P])(img);bind('zbar_image_scanner_destroy',None,[P])(scanner)
print('PASS: actual QR decoding reproduced the exact event URL.')
