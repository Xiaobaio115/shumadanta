"""R74 offline experiment. Every execution writes only to a fresh .run/r74-hair-* directory."""
import sys, os, uuid, json, hashlib, runpy, shutil, contextlib, copy
from pathlib import Path
sys.dont_write_bytecode = True
APP = Path(__file__).resolve().parents[1]
NINE = APP/'.run/r59-hair-repair-ui-d25ba0b3-3008-4704-88d5-cb80a1cfaa83'
OLD = APP/'.run/r63-hair-repair-ui-9345fa1d-fe64-4a29-a13f-247e83e69b05'
RUN = APP/'.run'/('r74-hair-'+str(uuid.uuid4()))
RUN.mkdir()
print(RUN.name, flush=True)
os.chdir(RUN)
for key in ('MPLCONFIGDIR', 'TEMP', 'TMP', 'TMPDIR'):
    os.environ[key] = str(RUN)
sys.path.insert(0,str(APP/'worker'))
import numpy as np
from PIL import Image
from studio_worker import imaging as im, segment
from studio_worker.config import Limits
from studio_worker.recipe import validate_recipe

W,H=4024,6024
read=lambda p: json.loads(p.read_text(encoding='utf8'))
sha=lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
count=lambda a: int(np.count_nonzero(a))
def write(name,data):
    (RUN/name).write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n',encoding='utf8')

def mask(r):
    return next(l['mask'] for l in r['localAdjustments'] if l['id']==r['background']['foregroundMaskId'])

protocol=read(NINE/'probe-protocol.json')
assert protocol==read(OLD/'probe-protocol.json')==read(APP/'verification/r43-hair-guides/protocol.json')
assert protocol['cropXYXY']==[1370,2080,2180,2900]
source=APP/protocol['source']
assert sha(source)==protocol['rgbSha256']
region=read(NINE/'stroke-plan.json')['repairRegionXYXY']
assert region==read(OLD/'stroke-plan.json')['repairRegionXYXY']==[1200,1950,2300,2810]
x0,y0,x1,y1=region
worker=read(NINE/'report.json')['workerSources']
assert worker==read(OLD/'report.json')['workerSources'] and all(sha(APP/f)==h for f,h in worker.items())
inputs={}
for run in (NINE,OLD):
    files={p['file']:p['sha256'] for p in read(run/'pixel-report.json')['files']}
    for f in ('baseline.png','repaired.png','repaired-recipe.json','baseline-recipe.json','probe-protocol.json','stroke-plan.json','report.json','pixel-report.json'):
        digest=sha(run/f)
        if f.endswith('.png'): assert digest==files[f]
        inputs[(run/f).relative_to(APP).as_posix()]=digest

for f in ('baseline.png','baseline-recipe.json','probe-protocol.json'):
    shutil.copyfile(NINE/f,RUN/f)
initial=read(NINE/'baseline-recipe.json')
r9,r21=[read(run/'repaired-recipe.json') for run in (NINE,OLD)]
s,t=[mask(r)['strokes'] for r in (r9,r21)]
assert [len(s),len(t)]==[9,21] and len(s[8]['points'])==51
# Coordinates on the frozen 810 x 820 crop. The short return avoids leaving an island.
patch=[[332,707],[343,708],[362,701],[376,696],[391,691],[382,676]]
def last(dx=0,dy=0):
    return dict(mode='ERASE',radius=12/W,hardness=.8,opacity=1,
                points=[[(1370+x+dx)/W,(2080+y+dy)/H] for x,y in patch])
outer=s[8]['points']
merged=dict(s[8],points=outer[2:9]+s[7]['points']+outer[17:])
seven=s[:6]+[merged]
eight=seven+[last()]
recipe=copy.deepcopy(r9)
mask(recipe)['strokes']=eight
write('repaired-recipe.json',recipe)
def local(stroke):
    return dict(mode=stroke['mode'],hardness=stroke['hardness'],opacity=stroke['opacity'],
                radiusPixels=round(stroke['radius']*W),
                points=[[round(x*W-1370,6),round(y*H-2080,6)] for x,y in stroke['points']])
write('stroke-plan.json',dict(operations=list(map(local,eight)),repairRegionXYXY=region,
    cropXYXY=protocol['cropXYXY'],sourceTrace='verification/r43-hair-guides/manual-trace.json',
    description='Source-pixel guide. Exact normalized strokes are in repaired-recipe.json. No new UI run.'))
decoded=im.decode_image(source,Limits())
assert decoded.image.size==(W,H) and decoded.image.mode=='RGB'
def render(r):
    validated=validate_recipe(copy.deepcopy(r),r['source']['photoId'],sha(source))
    return im.render(decoded,validated)

def compare(a,b):
    assert a.size==b.size==(W,H) and a.mode==b.mode=='RGBA'
    n=0
    for top in range(0,H,128):
        box=(0,top,W,min(H,top+128))
        n+=count(np.any(np.asarray(a.crop(box))!=np.asarray(b.crop(box)),axis=-1))
    return n

with Image.open(NINE/'baseline.png') as a, Image.open(OLD/'baseline.png') as b:
    checks={'historicalBaselines':compare(a,b)}
    assert checks['historicalBaselines']==0
for label,r,ref in [('model',initial,NINE/'baseline.png'),('nine',r9,NINE/'repaired.png'),('twentyOne',r21,OLD/'repaired.png')]:
    with Image.open(ref) as old,render(r) as replay:
        checks[label]=compare(replay,old)
        assert checks[label]==0, checks
        print('Full RGBA replay',label,checks[label],flush=True)
with render(recipe) as final:
    final.save('repaired.png',compress_level=3)
    with Image.open('repaired.png') as saved: assert compare(final,saved)==0
    extend=copy.deepcopy(r9)
    mask(extend)['strokes'].append(last())
    with render(extend) as appended: checks['ninePlusOneVsEight']=compare(final,appended)
    assert checks['ninePlusOneVsEight']==0
print('Running frozen pixel checker',flush=True)
checker=APP/'scripts/verify-r58-hair-pixels.py'
with (RUN/'checker.log').open('w',encoding='utf8') as out,contextlib.redirect_stdout(out):
    runpy.run_path(str(checker))['main'](APP,RUN)
report=read(RUN/'pixel-report.json')
assert report['quality']['allDisksPassed'] and report['shoulderChangedPixels']==0
print('Pixel checker passed',flush=True)

# Compare changed sets, not just aggregate counts. Region slices use half-open coordinates.
def alpha(file):
    with Image.open(file) as image:
        return np.asarray(image.crop(region).getchannel('A'))
B,N,O,F=[alpha(f) for f in (NINE/'baseline.png',NINE/'repaired.png',OLD/'repaired.png',RUN/'repaired.png')]
seed=im._sample_alpha(segment.alpha_table(sha(source),decoded.image),W,H,y0,y1,x0,x1)
def paint(strokes,seed=seed):
    brush=im.BrushMask(dict(inverted=False,strokes=strokes),W,H)
    return brush.weights(W,H,y0,y1,left=x0,right=x1,seed=seed)
def byte(a): return np.rint(a*255).astype('uint8')
def support(strokes):
    for _,radius,_,_,bounds,_ in im.BrushMask(dict(inverted=False,strokes=strokes),W,H).strokes:
        assert bounds[0]>=x0 and bounds[1]>=y0 and bounds[2]<=x1 and bounds[3]<=y1
    hard=[dict(z,mode='ADD',opacity=1,hardness=1) for z in strokes]
    return paint(hard,None)>0
S,T,U=map(support,(s,t,eight))
assert not (U&~T).any()
assert np.array_equal(byte(seed),B) and np.array_equal(byte(paint(eight)),F)
Y,X=np.ogrid[y0-2080:y1-2080,x0-1370:x1-1370]
fg=np.zeros_like(B,bool)
disks=[]
for group,values in protocol['referenceDisks'].items():
    bg='Background' in group
    for x,y,radius in values:
        d=(X-x)**2+(Y-y)**2<=radius**2
        if not bg: fg|=d
        disks.append((group,x,y,d,95 if bg else 5))
assert len(disks)==22
def scores(a):
    p=[float(np.percentile(a[d],q)) for _,_,_,d,q in disks]
    return dict(passed=sum(v<=26 if q==95 else v>=230 for v,(*_,q) in zip(p,disks)),
                earP95=p[next(i for i,(_,x,y,_,_) in enumerate(disks) if (x,y)==(381,694))],
                foregroundChangedVsModel=count(a[fg]!=B[fg]),foregroundMin=int(a[fg].min()))
def box(d):
    y,x=np.nonzero(d)
    return [int(x.min()+x0),int(y.min()+y0),int(x.max()+x0+1),int(y.max()+y0+1)] if x.size else None
def summary(a,support):
    return dict(**scores(a),changedAlpha=count(a!=B),brushPixels=count(support),changedBoundsXYXY=box(a!=B))
def delta(ref,refsupport):
    return dict(different=count(F!=ref),differentXYXY=box(F!=ref),newlyChanged=count((F!=B)&(ref==B)),
                noLongerChanged=count((F==B)&(ref!=B)),brushAdded=count(U&~refsupport),brushRemoved=count(refsupport&~U))
comparisons=dict(nine=summary(N,S),twentyOne=summary(O,T),eight=summary(F,U))
assert all(m['changedAlpha']==read(run/'pixel-report.json')['changedAlphaPixels'] for m,run in zip(comparisons.values(),(NINE,OLD,RUN)))
assert comparisons['eight']['passed']==22 and comparisons['eight']['foregroundChangedVsModel']==0
# Supplemental guard patches, distinct from the frozen disks and not counted as passes.
guards={}
for name,rect in [('neck',[405,673,417,689]),('collar',[364,717,401,729]),('ear',[301,546,327,565])]:
    x,y,x2,y2=rect
    d=(X>=x)&(X<x2)&(Y>=y)&(Y<y2)
    guards[name]=dict(localXYXY=rect,alphaChangesVsNine=count(F[d]!=N[d]),minAlpha=int(F[d].min()))
assert all(m['alphaChangesVsNine']==0 for m in guards.values())
base7=paint(seven)
assert np.array_equal(byte(base7),N)
variants={}
for name,strokes in [('omit7',s[:6]+s[7:]),('omit7and8',s[:6]+s[8:]),('merged7',seven),('merged7plusPatch',eight)]:
    A=byte(paint(strokes))
    variants[name]=dict(**scores(A),differentFromNine=count(A!=N),diffXYXY=box(A!=N))
shift=[]
for dx in range(-4,5):
    for dy in range(-4,5):
        A=byte(paint([last(dx,dy)],base7))
        shift.append(dict(dx=dx,dy=dy,**scores(A),newChangesOutside21=count((A!=B)&(N==B)&(O==B))))
assert np.all((F[F!=N]>=O[F!=N]) & (F[F!=N]<N[F!=N]))
summary_report=dict(scope='Offline Worker render on one previously measured decoded portrait. No UI, save/restart or visual acceptance.',
    output=RUN.relative_to(APP).as_posix(),dimensions=[W,H],source=protocol['source'],rgbSha256=sha(source),
    modelSha256=sha(segment.MODEL_PATH),workerSourcesMatched=len(worker),inputSha256=inputs,fullRgbaDiffPixels=checks,
    comparisons=comparisons,deltaVsNine=delta(N,S),deltaVsTwentyOne=delta(O,T),
    changedOutsideUnionOfEarlierEdits=count((F!=B)&(N==B)&(O==B)),
    lastStrokeBelowTwentyOne=count((F!=N)&(F<O)),foregroundDiskUnionPixels=count(fg),extraGuards=guards,
    ablations=variants,lastStrokeTranslations=shift,translationsPassed=sum(z['passed']==22 for z in shift),
    bounds='All boxes are full-frame XYXY, exclusive upper edges unless labeled local. Brush union uses hard disks at pixel centers.',
    visualAcceptance='OPEN',sha256={f:sha(RUN/f) for f in ['repaired.png','repaired-recipe.json','stroke-plan.json','pixel-report.json']},
    replaySha256=sha(Path(__file__).resolve()),pixelCheckerSha256=sha(checker))
write('report.json',summary_report)
print(json.dumps(comparisons),RUN.name,flush=True)
