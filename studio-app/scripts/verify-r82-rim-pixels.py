"""Check actual web exports against the original selection and render matching crops."""
from pathlib import Path
import sys, runpy, json
import numpy as np
from PIL import Image, ImageDraw, ImageFont
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/'worker'))
from studio_worker.polygon import PolygonMask
lib=runpy.run_path(str(root/'scripts/verify-r80-coffee-background.py'))
sha,read,checked=lib['sha'],lib['read'],lib['checked']
run=(root/sys.argv[1]).resolve()
assert run.parent==root/'.run' and run.name.startswith('r82-rim-')
r=read(run/'report.json'); assert r['status']=='passed' and r['portReleased'] and all(r['protectedUnchanged'].values()) and r['selectedBuildUnchanged']
old=read(checked(r['reference']['file'],r['reference']['sha256']));assert old['build']['jarSha256']!=r['build']['jarSha256']==read(root/r['build']['report'])['webJar']['sha256']
source=np.asarray(Image.open(checked(r['fixture']['file'],r['fixture']['sha256'])).convert('RGB'))
orig=root/old['runDir']; edits,files,restart=[c['result'] for c in r['checks'][4:]]
a,b=edits['initial'],edits['corrected'];assert a['holes']==b['holes'] and len(b['holes'])==4
assert [j for j,(u,v) in enumerate(zip(a['points'],b['points'])) if u!=v]==[5,6,7] and a=={**b,'points':a['points']}
assert a['feather']==.0025 and edits['indices']==[5,6,7] and all(edits[k] for k in ['escape','keyboardReplay','oneUndo'])
assert not (run/'pixels.json').exists()
for row in (files['transparent'],files['black'],files['white'],files['restored'],restart['after']):
 checked(row['file'],row['sha256'])
 if 'recipe' in row: assert read(checked(row['recipe'],row['recipeSha256']))['localAdjustments'][0]['mask']==b
for row in old['checks'][7]['result'].values():
 if type(row)==dict and 'file' in row:checked(row['file'],row['sha256'])
load=lambda p: np.array(Image.open(p))
pre,post=load(orig/'one-pixel.png'),load(run/'rim.png')
assert all(np.array_equal(post,load(run/n)) for n in ['rim-restored.png','rim-restart.png'])
for img,mask in [(pre,a),(post,b)]:
 w=PolygonMask(mask,600,400).weights(600,400,0,400)
 assert np.array_equal(img[:,:,:3],source) and np.array_equal(img[:,:,3],np.rint(w*255))
alpha=post[:,:,3].astype(int)-pre[:,:,3]; y,x=np.nonzero(alpha); assert len(y)>0
bbox=[int(x.min()),int(y.min()),int(x.max()+1),int(y.max()+1)]
# Only the four segments adjacent to the three adjusted points can change. Allow the 2-pass blur.
area=np.zeros_like(alpha,dtype=bool);area[114:319,70:118]=True;assert not alpha[~area].any()
stats={}
for name in ['black','white']:
 img=load(run/f'rim-{name}.png');d=np.abs(img.astype(int)-lib['linear_composite'](source,w,name=='white'));assert d.max()<=1
 change=np.any(img!=load(orig/f'one-{name}.png'),axis=2);assert not change[~area].any()
 stats[name]=dict(changedPixels=int(change.sum()),maxReferenceError=int(d.max()))
# Fixed patch external to the ceramic plate, inspected in the full-resolution source.
probe=[73,215,76,236];vals=[im[215:236,73:76,3] for im in [pre,post]]
result=dict(status='passed',report=sha(run/'report.json'),alphaDecreased=int((alpha<0).sum()),alphaIncreased=int((alpha>0).sum()),boundsExclusive=bbox,otherRgbChanges=0,changedOutsideArea=0,holesPreserved=len(b['holes']),probe=probe,nonzeroAlpha=[int(np.count_nonzero(v)) for v in vals],meanAlpha=[round(float(v.mean()),2) for v in vals],composites=stats,independentRatings=0,qualityComplete=False)
assert result['meanAlpha'][1] < result['meanAlpha'][0]
# Check an adjacent interior strip too. Transparency alone does not establish fidelity.
result['inside']=[82,215,85,236]
result['insideMinAlpha']=[int(im[215:236,82:85,3].min()) for im in [pre,post]]
assert result['insideMinAlpha']==[255,255]
out=Image.new('RGB',(1160,762),'#17191c'); draw=ImageDraw.Draw(out)
def txt(x,y,t,size=18,color='#e8eaed',bold=False):
 font=ImageFont.truetype('C:/Windows/Fonts/msyh'+('bd' if bold else '')+'.ttc',size);assert draw.textbbox((x,y),t,font=font)[2]<1150;draw.text((x,y),t,font=font,fill=color)
gold='#ffd17a';txt(28,17,'局部贴边    /    单击一个外轮廓顶点',28,bold=True);txt(860,25,'R82   ·   网页导出   ·   羽化 1 px',17,gold)
for x0,caption,src,prefix in [(30,'调整前',orig,'one'),(590,'调整后',run,'rim')]:
 txt(x0,75,caption+'    /    白底放大 4 倍',19,gold)
 for y0,colour in [(115,'white'),(408,'black')]:
  crop=Image.open(src/f'{prefix}-{colour}.png').crop((46,186,181,249)).resize((540,252),Image.Resampling.NEAREST);out.paste(crop,(x0,y0))
 txt(x0,374,caption+'    /    黑底放大 4 倍',17)
txt(30,682,f'三个顶点自动调整，{len(y):,} 个像素的透明度变化。原图 RGB 和四个孔洞保持不变。',18)
txt(30,720,'单张照片局部贴边示例    ·    Rachel Michetti / Pikolo Espresso Bar    ·    CC0',16,'#bcc1c6')
sheet=root/'verification/R82-RIM.png';assert not sheet.exists();out.save(sheet);result['sheet']=sha(sheet)
(run/'pixels.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf8');print(result)
