from pathlib import Path
import numpy as np, json, sys,hashlib
from PIL import Image
root=Path(__file__).resolve().parents[1]
run=root/'.run/r64-glass-ui-0557b419-b8fa-47a0-bba7-2ebcbfbf922c'
if len(sys.argv)>1:run=(root/sys.argv[1]).resolve()
assert run.parent==root/'.run' and run.name.startswith(('r64-glass-ui-', 'r66-glass-ui-'))
r66=run.name.startswith('r66-glass-ui-')
out=root/'verification'/('r66-glass' if r66 else 'r64-glass');out.mkdir(exist_ok=True)
meta=json.loads((run/'report.json').read_text('utf8'))
assert meta['status']=='passed' and len(meta['checks'])==4
sys.path.insert(0,str(root/'worker'))
from studio_worker.masks import BrushMask
source=root/meta['source']['file']
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
assert sha(source)==meta['source']['sha256']
images=[Image.open(source).convert('RGB')]
for name in ('glass','black','white','restore','restart'):
    path=run/(name+'.png')
    input_record,solid_record,restart_record=[c['result'] for c in meta['checks'][1:]]
    record={'glass':input_record['beforeExport'],'white':solid_record['white'],'black':solid_record['black'],
            'restore':solid_record['restored'],'restart':restart_record['after']}[name]
    assert root/record['file']==path and sha(path)==record['sha256']
    images.append(Image.open(run/(name+'.png')).convert('RGBA'))
raw,transparent,black,white,back,restart=images
assert all(im.size==(2048,1536) for im in images)
assert transparent.tobytes()==back.tobytes()==restart.tobytes()
recipes=[json.loads((run/(n+'.json')).read_text('utf8')) for n in ('glass','black','white','restore')]
mask=recipes[0]['localAdjustments'][0]['mask']
assert all(r['localAdjustments']==recipes[0]['localAdjustments'] for r in recipes)
assert mask['kind']=='BRUSH' and len(mask['strokes'])==11
alpha=np.array(transparent)[:,:,3]
weights=BrushMask(mask,*raw.size).weights(*raw.size,0,raw.height)
expected=np.rint(weights*255)
err=np.abs(alpha-expected)
assert np.max(err)<=1
stats=dict(webReport=meta['runDir']+'/report.json',webReportSHA256=sha(run/'report.json'),jar=meta['build']['sha256'],source=meta['source'],
    transparent=int(np.sum(alpha==0)),partial=int(np.sum((alpha>0)&(alpha<255))),opaque=int(np.sum(alpha==255)),
    maxAlphaDelta=float(np.max(err)),restoredDiff=0,restartDiff=0,regions={},solids={},qualityAccepted=False)
if r66:
    probes=meta['inspection']['probes']
    assert [(p['x'],p['y']) for p in probes]==[(170,126),(209,122),(221,330),(422,170),(80,120)]
    stats['probes']=[]
    for p in probes:
        x,y=p['x']*raw.width//640,p['y']*raw.height//480
        v=int(alpha[y,x]);percent=p['percent'];actual=float(weights[y,x])*100
        # UI reports tenths of a percent, PNG stores 1/255 steps.
        assert abs(percent-actual)<=0.050001 and abs(v-percent*2.55)<=0.627501,(p,v,actual)
        stats['probes'].append(dict(pixel=[x,y],percent=percent,alphaByte=v,replayedPercent=actual))
    previous=root/'.run/r64-glass-ui-0557b419-b8fa-47a0-bba7-2ebcbfbf922c'
    oldmask=json.loads((previous/'glass.json').read_text('utf8'))['localAdjustments'][0]['mask']
    old=np.array(Image.open(previous/'glass.png').convert('RGBA'))
    assert np.array_equal(old[:,:,:3],np.asarray(transparent)[:,:,:3])
    oldweights=BrushMask(oldmask,*raw.size).weights(*raw.size,0,raw.height)
    assert np.array_equal(np.rint(oldweights*255),old[:,:,3])
    distances=[]
    for a,b in zip(mask['strokes'],oldmask['strokes'],strict=True):
        assert {k:v for k,v in a.items() if k!='points'}=={k:v for k,v in b.items() if k!='points'}
        # Pointer events can omit intermediate vertices on a straight segment.
        # Compare both sets of sampled points against the opposite polyline.
        for lhs,rhs in ((a,b),(b,a)):
            pts=np.asarray(lhs['points'])*raw.size
            line=np.asarray(rhs['points'])*raw.size
            segments=np.diff(line,axis=0)
            rel=pts[:,None,:]-line[None,:-1,:]
            u=np.clip(np.sum(rel*segments,axis=2)/np.maximum((segments**2).sum(axis=1),1e-16),0,1)
            distances.extend(np.min(np.linalg.norm(rel-u[:,:,None]*segments,axis=2),axis=1))
    diff=np.abs(old[:,:,3].astype('int16')-alpha)
    stats['r64Comparison']=dict(maxStrokeDeltaPx=float(max(distances)),rgbChanged=0,alphaChanged=int(np.count_nonzero(diff)),maxAlphaDelta=int(diff.max()))
    assert max(distances)<0.001 and diff.max()<=1
regions={'bowl':(161,113,179,148),'highlight':(204,111,214,140),'stem':(218,308,226,336),'rightGlass':(415,152,435,178),'outside':(67,118,95,151)}
for name,box in regions.items():
    l,t,r,b=[round(v*3.2) for v in box];stats['regions'][name]=float(np.mean(alpha[t:b,l:r])/255)
assert 0<stats['regions']['bowl']<stats['regions']['highlight']<=1 and stats['regions']['rightGlass']==stats['regions']['outside']==0
for color,im in ((0,black),(255,white)):
    max_delta=0;changed=0
    for y in range(0,1536,128):
        box=(0,y,2048,y+128);src=np.asarray(transparent.crop(box))[:,:,:3]/255
        lin=np.where(src<=.04045,src/12.92,((src+.055)/1.055)**2.4)
        a=weights[y:y+128,:,None];mix=lin*a+(color/255)*(1-a)
        code=np.rint(255*np.where(mix<=.0031308,12.92*mix,1.055*mix**(1/2.4)-.055))
        actual=np.asarray(im.crop(box));assert np.all(actual[:,:,3]==255)
        diff=np.max(np.abs(actual[:,:,:3]-code),axis=2)
        max_delta=max(max_delta,int(diff.max()));changed+=int(np.sum(diff>1))
    stats['solids'][str(color)]={'maxCodeDifference':max_delta,'pixelsBeyondOne':changed}
    assert changed==0,stats
panels=[raw,white.convert('RGB'),black.convert('RGB')]
for name,box,dims in [('overview',(290,0,1110,1536),(410,768)),('bowl',(455,245,990,535),(535,290)),('foot',(378,1165,1008,1460),(630,295))]:
    sheet=Image.new('RGB',(dims[0]*3,dims[1]))
    for i,im in enumerate(panels):sheet.paste(im.crop(box).resize(dims,Image.Resampling.LANCZOS),(dims[0]*i,0))
    sheet.save(out/(name+'.png'))
(out/'results.json').write_text(json.dumps(stats,indent=2)+'\n',encoding='utf8');print(json.dumps(stats,indent=2))
