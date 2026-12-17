from pathlib import Path
from hashlib import sha256
import sys, json
from PIL import Image, ImageDraw, ImageFont
import numpy as np
import cv2
ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'verification/r73-detail'
if not __debug__: raise RuntimeError('Assertions must be enabled')
def digest(p): return sha256((ROOT/p).read_bytes()).hexdigest()
def bound(ref):
    assert digest(ref['file'])==ref['sha256'], ref['file']
    return ROOT/ref['file']
index=json.loads(bound(json.loads((ROOT/'verification/R73-EVIDENCE.json').read_text('utf8'))['supplemental']).read_text('utf8'))
r=json.loads(bound(index['receipts']['sr']).read_text('utf8'))
assert all(digest(p)==h for p,h in r['workerSources'].items())
sys.path.insert(0,str(ROOT/'worker'))
from studio_worker import super_resolution as sr
from studio_worker.creative import apply_detail
cv2.setNumThreads(2)
cv2.ocl.setUseOpenCL(False)
assert digest(sr.MODEL_PATH)==sr.MODEL_SHA256==r['modelHashes'][sr.MODEL_PATH.name]
from studio_worker.imaging import decode_image
from studio_worker.config import Limits
source=decode_image(bound(r['sources'][0]),Limits()).image.convert('RGB')
icc=Image.open(bound(next(x for x in r['records'] if x['file'].endswith('/saved.png')))).info['icc_profile']
assert source.size==(1024,1024)
web={Path(x['file']).stem:x for x in r['records']}
assert web['saved']['request']['recipe']['detail']['denoise']==.35
# Fixed source-space ROIs on the input, before reading any paired outputs.
boxes={'hair':(318,532),'eyelid':(742,48),'cheek':(726,374),'flyaway':(370,636)}
report=dict(source=r['sources'][0],model=sr.MODEL_SHA256,script=digest(Path(__file__)),jar=index['jar']['sha256'],
            webReceipt=index['receipts']['sr'],nativeMatches={},visualAcceptance='REQUIRES_REVIEW',boxes=boxes,side=112,
            reference='1024px input, downsampled once to 512px with Lanczos for reconstruction only',results={})
OUT.mkdir(parents=True,exist_ok=True)
def generate(im,verify=False):
    images=[]
    for name in ('initial','saved'):
        cfg=web[name]['request']['recipe']['detail']
        clean=apply_detail(im,cfg)
        normal=clean.resize(tuple(2*d for d in clean.size),Image.Resampling.BICUBIC)
        actual=sr.apply(clean,cfg['superResolution'])
        if verify:
            target=Image.open(bound(web[name])).convert('RGB')
            diff=np.count_nonzero(np.any(np.asarray(actual)!=np.asarray(target),axis=2))
            print(name, 'changed pixels vs web', diff)
            assert diff==0
            report['nativeMatches'][name]=web[name]['sha256']
        assert normal.tobytes()!=actual.tobytes()
        images.extend((normal,actual))
    return images

def crop(im,xy):
    x,y=xy; scale=im.width//1024
    return im.crop(tuple(v*scale for v in (x,y,x+112,y+112)))

def sheet(name,items,labels):
    board=Image.new('RGB',(128+232*len(items),54+232*len(boxes)),(24,28,34))
    draw=ImageDraw.Draw(board); font=ImageFont.truetype('C:/Windows/Fonts/msyh.ttc',17)
    for i,t in enumerate(labels): draw.text((240+232*i,26),t,font=font,anchor='mm',fill='#f6e6c5')
    cells=[]
    for j,(xy,label) in enumerate(zip(boxes.values(),['成束发丝','眼睑','面颊','零散发丝'])):
        y=54+232*j
        draw.text((64,y+112),label,anchor='mm',font=font,fill='#e1eaf4')
        for i,im in enumerate(items):
            tile=crop(im,xy).resize((224,224),Image.Resampling.NEAREST)
            x=128+232*i; board.paste(tile,(x,y));cells.append(((x,y,x+224,y+224),tile.tobytes()))
    p=OUT/(name+'.png');board.save(p,icc_profile=icc)
    with Image.open(p) as packed:
        for rect,pixels in cells: assert packed.crop(rect).tobytes()==pixels
    report[name]=dict(sha256=digest(p),cells=len(cells))
labels=['普通放大','FSRCNN','降噪后普通放大','降噪后 FSRCNN']
sheet('native',generate(source,True),labels)
recon=generate(source.resize((512,512),Image.Resampling.LANCZOS))
sheet('reconstruction',[source,*recon],['原尺寸参考',*labels])
for name,xy in boxes.items():
    ref=np.asarray(crop(source,xy),dtype=float)
    metrics={}
    for method,img in zip(['bicubic','model','cleanBicubic','cleanModel'],recon):
        error=np.asarray(crop(img,xy),dtype=float)-ref
        metrics[method]=dict(mae=float(np.abs(error).mean()),rmse=float(np.sqrt(np.mean(error**2))))
    report['results'][name]=metrics
    print(name, [round(m['mae'],3) for m in metrics.values()])
(OUT/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
