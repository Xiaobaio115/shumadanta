from pathlib import Path
import sys,hashlib,json
from PIL import Image,ImageDraw,ImageFont
import numpy as np
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/'worker'))
from studio_worker.polygon import PolygonMask
run=root/'.run/r52-coffee-stroke-ui-d2a440a7-d0ac-4834-b865-3f276c4a3b01'
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
r=json.loads((run/'report.json').read_text());p=json.loads((root/'releases/current-web-build.json').read_text());assert r['status']=='passed' and r['build']['jarSha256']==p['sha256']==sha(root/p['jar'])
assert sha(root/'worker/studio_worker/polygon.py')==r['workerSources']['worker/studio_worker/polygon.py']
first,_,failed,fix,end=[x['result'] for x in r['checks']];mask=fix['mask'];assert failed['unchangedDraft'] and fix['oneUndo']
def image(row):
 f=root/row['file'];assert sha(f)==row['sha256'];im=Image.open(f);assert im.size==(600,400);return im.convert('RGB')
source=image(r['fixture']);export=image(end['beforeExport']);assert export.tobytes()==image(end['exported']).tobytes()
w,h=source.size;weights=PolygonMask(mask,w,h).weights(w,h,0,h)
changed=np.any(np.asarray(source)!=np.asarray(export),axis=2);different=int(changed.sum());outside=int(np.count_nonzero(changed&(weights==0)))
assert different==end['regionObservation']['changedPixels'] and outside==0
preview=source.copy();d=ImageDraw.Draw(preview)
def coords(pts):return [(round(x*w),round(y*h)) for x,y in pts]
def outline(draw,pts,color):
 xy=coords(pts);draw.line(xy+xy[:1],fill='#141617',width=4,joint='curve');draw.line(xy+xy[:1],fill=color,width=2,joint='curve')
outline(d,first['actualPoints'],'#f6cf80');marks=fix['request']['hints'];assert len(marks)==28
for i,mark in enumerate(marks):
 x,y=coords([(mark['x'],mark['y'])])[0];radius=round(mark['radius']*h)
 d.ellipse((x-radius,y-radius,x+radius,y+radius),fill='#a4e8fa' if i<18 else '#ff9856',outline='#111111')
coverage=Image.fromarray(np.rint(weights*255).astype('uint8'));overlay=Image.composite(source,source.point(lambda x:round(x*.27)),coverage)
d=ImageDraw.Draw(overlay);outline(d,mask['points'],'#ffe1a6')
for ring in mask['holes']:outline(d,ring,'#9eeafe')
canvas=Image.new('RGB',(1280,1024),'#18191b');d=ImageDraw.Draw(canvas)
def label(x,y,s,n=18,color='#f2efeb',bold=False):
 f=ImageFont.truetype('C:/Windows/Fonts/msyh'+('bd' if bold else '')+'.ttc',n);d.text((x,y),s,font=f,fill=color)
label(30,16,'智能圈选   /   咖啡杯与餐具',29,bold=True);label(990,25,'R80     600 × 400     原图尺寸',17,'#f6cf80')
for x,y,title,photo in [(30,99,'01   粗圈和保留提示，橙色为补画的一笔',preview),(650,99,f'02   贴合后的外轮廓，蓝线标出 {len(mask["holes"])} 个孔洞',overlay),(30,552,'03   蒙版覆盖率，白色区域受调整影响',coverage),(650,552,'04   局部曝光 +0.5 EV，网页实际导出',export)]:
 label(x,y-34,title,18);canvas.paste(photo,(x,y))
label(30,972,f'{different:,} 个像素变化，蒙版覆盖率为零的区域有 {outside} 个像素变化。',17,'#f6cf80');label(745,975,'Rachel Michetti / Pikolo Espresso Bar     ·     CC0',16,'#c2c3c8')
canvas.save(root/'verification/R80-COFFEE.png');print('changed',different,'outside',outside,'holes',len(mask['holes']),'mask coverage',np.count_nonzero(weights))
