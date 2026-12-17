from pathlib import Path
import json,sys,hashlib,runpy
import numpy as np
from PIL import Image, ImageFont, ImageDraw
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/'worker'))
from studio_worker.polygon import PolygonMask
lib=runpy.run_path(str(root/'scripts/verify-r80-coffee-background.py'))
sha=lib['sha']; checked=lib['checked']; read=lib['read']
run=root/'.run/r81-coffee-background-afcf204a-c2bc-451b-aba4-83d15e00408c'
r=read(run/'report.json'); assert r['status']=='passed' and r['portReleased']
old=read(lib['RUN']/'pixels.json');assert old['status']=='passed'
source=np.asarray(Image.open(checked(r['fixture']['file'],r['fixture']['sha256'])).convert('RGB'))
assert r['fixture']['sha256']==old['source']['sha256']
checks=[c['result'] for c in r['checks']];mask=checks[3]['mask'];assert mask['feather']==.02
ref=checks[7];assert ref['results']==[0,2,1];assert checks[8]['after']['revisionId']==ref['restored']['revisionId']
photos={};stats={}
for i in [4,5,6,7,8]:
 for row in ([checks[i]] if i==4 else [v for v in checks[i].values() if isinstance(v,dict) and 'file' in v]):
  file=checked(row['file'],row['sha256']);name=file.stem;im=Image.open(file);assert im.size==(600,400)
  px=1 if i>=7 else (0 if name=='sharp' else 8)
  m={**mask,'feather':px/400};w=PolygonMask(m,600,400).weights(600,400,0,400)
  if 'recipe' in row:
   recipe=read(checked(row['recipe'],row['recipeSha256']));layer,=recipe['localAdjustments'];assert layer['mask']==m
   assert layer['id']==recipe['background']['foregroundMaskId']
  a=np.array(im);photos[name]=im
  if im.mode=='RGBA':
   assert np.array_equal(a[:,:,:3],source);assert np.array_equal(a[:,:,3],np.rint(w*255))
   stats[name]=lib['counts'](a[:,:,3]);stats[name]['alphaMismatch']=0
  else:
   assert im.mode=='RGB' and name.endswith(('white','black'))
   diff=np.abs(a.astype(int)-lib['linear_composite'](source,w,name.endswith('white')));assert diff.max()<=1
   stats[name]={'maxDifference':int(diff.max()),'changedPixels':int(np.any(diff,axis=2).sum())}
  if i<7:assert hashlib.sha256(a.tobytes()).hexdigest()==old['exports'][name]['pixelSha256']
assert len(stats)==11
for key in ['restart','one-restored']:assert photos[key].tobytes()==photos['one-pixel'].tobytes()
alpha=lambda key:np.array(photos[key])[:,:,3]
holes={}
for h in old['holes']:
 x,y=np.array(h['xy']).T;holes[h['id']]={k:alpha(k)[y,x].tolist() for k in ['sharp','one-pixel','transparent']}
assert len(holes)==4
out=Image.new('RGB',(1280,1050),'#17191c');d=ImageDraw.Draw(out)
def label(x,y,text,sz=18,color='#e8e8ea',bold=False):
 f=ImageFont.truetype('C:/Windows/Fonts/msyh'+('bd' if bold else '')+'.ttc',sz);assert d.textbbox((x,y),text,font=f)[2]<1260;d.text((x,y),text,font=f,fill=color)
gold='#f6cf80';label(30,18,'套索羽化    /    同一选区换底',29,bold=True);label(933,25,'R81    ·    600 × 400    网页实际导出',17,gold)
for x,key,title in [(30,'black','默认 2%    ·    原图半径 8 px'),(650,'one-black','快捷设置 1 px    ·    短边的 0.25%')]:
 label(x,74,title,20,gold);out.paste(photos[key],(x,110))
label(30,533,'盘沿局部    /    白底放大 3 倍，右图左侧仍有少量木纹',19)
for x,key in [(30,'white'),(650,'one-white')]:out.paste(photos[key].crop((30,150,230,214)).resize((600,192),Image.Resampling.NEAREST),(x,575))
label(30,792,'孔洞局部    /    透明通道放大 6 倍，越黑越透明',18)
for x,key,txt in [(30,'transparent','8 px'),(445,'one-pixel','1 px'),(860,'sharp','硬边')]:
 out.paste(photos[key].getchannel('A').crop((305,239,370,259)).resize((390,120),Image.Resampling.NEAREST),(x,836));label(x,966,txt,16,gold)
label(30,1007,'细孔处可以用硬边保留更多透明区域。羽化只改变边缘过渡，不移动轮廓。',16);label(845,1007,'Rachel Michetti / Pikolo Espresso Bar    ·    CC0',15,'#babfc8')
sheet=root/'verification/R81-COFFEE.png';out.save(sheet)
summary=dict(status='passed',report=sha(run/'report.json'),files=stats,holes=holes,partialReduction=stats['transparent']['partial']-stats['one-pixel']['partial'],sheet=sha(sheet),qualityComplete=False,independentRatings=0)
(run/'pixels.json').write_bytes((json.dumps(summary,indent=2)+'\n').encode());print(summary)
