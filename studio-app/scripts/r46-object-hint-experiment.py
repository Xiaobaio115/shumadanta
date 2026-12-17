"""Isolated R46 GrabCut initialization and explicit-hint experiment (CPU, offline).
Run: .venv/Scripts/python.exe -B -X utf8 scripts/r46-object-hint-experiment.py
No product edits. Exit zero means evidence collected, NOT photographic quality passed.
"""
from __future__ import annotations
import sys
sys.dont_write_bytecode = True
import hashlib, importlib.util, json, os, platform, time, uuid
from datetime import datetime, timezone
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
HISTORY = ROOT / '.run/r45-real-object-20261205T134711Z-1188ef29'
spec = importlib.util.spec_from_file_location('r45_readonly', ROOT/'scripts/verify-r45-real-object-selection.py')
r45 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r45)
RUN = ROOT/'.run'/('r46-object-hints-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'-'+uuid.uuid4().hex[:8])
r45.no_links(RUN)
RUN.mkdir()
os.chdir(RUN)
WRITES = r45.restrict_writes(RUN)
(RUN/'temp').mkdir()
for key in ('TEMP','TMP','TMPDIR','MPLCONFIGDIR','XDG_CACHE_HOME'):
    os.environ[key] = str(RUN/'temp')
os.environ['PYTHONDONTWRITEBYTECODE']='1'
os.environ['OMP_NUM_THREADS']='1'
os.environ['OPENBLAS_NUM_THREADS']='1'
import tempfile
tempfile.tempdir=str(RUN/'temp')
sys.path.insert(0,str(ROOT/'worker'))
import cv2
import numpy as np
import PIL
from PIL import Image, ImageDraw, ImageFont
from studio_worker import object_refine as product
from studio_worker import polygon_geometry as geometry
from studio_worker.polygon import PolygonMask
from studio_worker.errors import WorkerError
cv2.setNumThreads(1)
cv2.ocl.setUseOpenCL(False)
START=time.perf_counter()

def sha(path): return hashlib.sha256(Path(path).read_bytes()).hexdigest()
def arr_sha(a): return hashlib.sha256(a.tobytes()).hexdigest()
def dump(path,obj): Path(path).write_text(json.dumps(obj,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
def save(path,a): Image.fromarray(a.astype(np.uint8)).save(path)
def now(): return datetime.now(timezone.utc).isoformat()
def relative(path): return Path(path).relative_to(ROOT).as_posix()
def raster_rough(points,shape):
    h,w=shape
    rough=np.rint(np.asarray(points)*[w-1,h-1]).astype(np.int32)
    inside=np.zeros(shape,np.uint8)
    cv2.fillPoly(inside,[rough],1)
    return rough,inside.astype(bool)

def strokes(shape,segments,radius):
    h,w=shape; result=np.zeros(shape,np.uint8)
    for segment in segments:
        pts=np.rint(np.asarray(segment)*[w-1,h-1]).astype(np.int32)
        for a,b in zip(pts,pts[1:]): cv2.line(result,tuple(a),tuple(b),255,2*radius+1)
        for p in pts: cv2.circle(result,tuple(p),radius,255,-1)
    return result>0

def norm_segments(segments,w=600,h=400):
    return [[[x/(w-1),y/(h-1)] for x,y in segment] for segment in segments]

def pixel_metrics(mask,scene):
    b=mask>0
    out={'pixels':int(b.sum()),'regions':{}}
    for key,box in scene.get('regions',{}).items():
        l,t,r,bt=box; roi=b[t:bt,l:r]
        out['regions'][key]={'pixels':int(roi.sum()),'total':int(roi.size),'fraction':float(roi.mean())}
    truth=scene.get('truth')
    if truth is not None:
        g=truth>0; union=(g|b).sum(); tp=(g&b).sum()
        out['truth']={'iou':float(tp/max(1,union)),'recall':float(tp/max(1,g.sum())),
                      'precision':float(tp/max(1,b.sum())),'falsePositive':int((b&~g).sum()),'falseNegative':int((g&~b).sum())}
    return out

def geometry_audit(opened,rough):
    contours,hierarchy=cv2.findContours(opened,cv2.RETR_TREE,cv2.CHAIN_APPROX_NONE)
    if not contours: return {'contours':0,'attempts':[]}
    links=hierarchy[0]
    oi=max((i for i,v in enumerate(links) if v[3]==-1),key=lambda i:cv2.contourArea(contours[i]))
    outer=contours[oi]
    holes=[contours[i] for i,v in enumerate(links) if v[3]==oi and cv2.contourArea(contours[i])>=4]
    holes.sort(key=lambda c:(cv2.boundingRect(c)[1],cv2.boundingRect(c)[0]))
    rings=[outer,*holes]; h,w=opened.shape
    out={'contours':len(contours),'outerArea':float(cv2.contourArea(outer)),
         'holeAreas':[float(cv2.contourArea(c)) for c in holes], 'holeCount':len(holes),
         'roughArea':float(cv2.contourArea(rough)),'attempts':[]}
    out['netArea']=out['outerArea']-sum(out['holeAreas'])
    for fraction in (.003,.0015,.00075,.0003,0,.005,.008,.012):
        norms=[]; attempt={'fraction':fraction,'rings':[]}
        for ring in rings:
            epsilon=max(.15,cv2.arcLength(ring,True)*fraction) if fraction else 0
            approx=cv2.approxPolyDP(ring,epsilon,True).reshape(-1,2)
            before=cv2.contourArea(ring); after=cv2.contourArea(approx)
            pts=[[round(float(x)/(w-1),6),round(float(y)/(h-1),6)] for x,y in approx]
            rec={'count':len(pts),'areaChangeRatio':abs(after-before)/max(before,1e-12)}
            attempt['rings'].append(rec)
            if not 3<=len(pts)<=256: attempt['rejection']='point_budget'; break
            if abs(after-before)>before*.08: attempt['rejection']='area_deviation'; break
            norms.append(pts)
        if len(norms)==len(rings):
            attempt['ringSimple']=[geometry.simple(p) for p in norms]
            attempt['touchesOuter']=[geometry.boundaries_intersect(norms[0],p) for p in norms[1:]]
            attempt['firstPointStrictlyInside']=[geometry.strictly_inside(p[0],norms[0]) for p in norms[1:]]
            attempt['validTopology']=geometry.valid_topology(norms[0],norms[1:])
            attempt['rejection']=None if attempt['validTopology'] else 'strict_topology'
        out['attempts'].append(attempt)
    return out

# All photo hints are manual input simulations fixed from SOURCE before inference.
# Coordinates live only in fixture descriptors; solver has no photo-specific rules.
coffee=np.asarray(Image.open(ROOT/'assets/samples/coffee.png').convert('RGB'))
assert sha(ROOT/'assets/samples/coffee.png') == r45.SOURCE_SHA
regions={k:v['box'] for k,v in r45.REGIONS.items()}
regions.update(cup_body=[278,232,295,250],cup_lower_body=[267,262,285,276],
               saucer_below_cup=[268,300,284,309],saucer_left_inside_cup_lasso=[187,290,195,303],
               spoon_inside_cup_lasso=[327,262,338,274])
handle=[[(214,258),(213,282)]]
full=[[(275,26),(300,26)],[(260,140),(280,148)],[(285,227),(285,257)],*handle]
bg=[[(267,302),(282,303)],[(189,292),(191,302)],[(330,264),(334,270)]]
scenes=[]
for case in r45.CASES:
    fg=full; background=bg
    if case['id']=='place-setting':
        fg=full+[[(130,230),(140,250)],[(345,275),(355,290)]]; background=[]
    elif case['id']=='handle-detail':
        fg=handle+[[(237,235),(247,242)]]
        background=[[(187,276),(188,292)],[(258,293),(258,302)]]
    scenes.append({'id':case['id'],'kind':'real-coffee','image':coffee,
                   'points':[[x/case['divisor'][0],y/case['divisor'][1]] for x,y in case['roughPixels']],
                   'regions':regions,'truth':None,'foreground':norm_segments(fg),
                   'anchor':norm_segments(handle),'background':norm_segments(background),
                   'hintsOrigin':'manual simulated user strokes, fixed before inference; no alpha truth'})

# Synthetic boundaries: exact binary truth, no claim of real photographic alpha accuracy.
def synthetic(name,truth,points=None,fg=None,bg=None,image=None):
    h,w=truth.shape
    if image is None:
        image=np.full((h,w,3),225,np.uint8); image[truth>0]=(43,80,165)
    if points is None: points=[[.06,.06],[.94,.06],[.94,.94],[.06,.94]]
    if fg is None: fg=[[[.28,.5],[.32,.5]]]
    scenes.append({'id':name,'kind':'synthetic','image':image,'truth':truth,'points':points,
                   'foreground':fg,'anchor':fg[:1],'background':bg or [],'regions':{},
                   'hintsOrigin':'fixture-specified strokes; dense exact binary truth reserved for evaluation'})
shape=(240,320)
t=np.zeros(shape,np.uint8); cv2.circle(t,(160,120),88,255,-1); cv2.circle(t,(160,120),38,0,-1)
synthetic('ring-hole',t,fg=[[[.27,.50],[.28,.60]]],bg=[[[.48,.5],[.52,.5]]])
t=t.copy(); cv2.rectangle(t,(160,116),(265,124),0,-1)
synthetic('open-notch',t,fg=[[[.27,.45],[.27,.55]]],bg=[[[.63,.5],[.77,.5]]])
t=np.zeros(shape,np.uint8); cv2.rectangle(t,(55,50),(180,195),255,-1); cv2.ellipse(t,(195,120),(65,52),0,0,360,255,9)
im=np.full((*shape,3),225,np.uint8); im[t>0]=(110,62,32); im[55:120,60:175]=(235,220,195)
# Distractor has the handle/body colour in known background, forcing colour ambiguity.
cv2.rectangle(im,(275,20),(319,220),(110,62,32),-1)
synthetic('shared-colour-handle',t,points=[[.10,.10],[.84,.10],[.84,.94],[.10,.94]],
          fg=[[[.3,.28],[.4,.28]],[[.35,.63],[.35,.73]],[[.80,.47],[.80,.53]]],
          bg=[[[.64,.49],[.70,.49]]],image=im)
t=np.zeros(shape,np.uint8); cv2.rectangle(t,(55,50),(155,195),255,-1); cv2.rectangle(t,(210,80),(255,160),255,-1); cv2.rectangle(t,(155,119),(210,120),255,-1)
synthetic('two-pixel-bridge',t,fg=[[[.3,.45],[.3,.55]],[[.72,.45],[.72,.55]]])
t=np.zeros(shape,np.uint8); cv2.circle(t,(160,120),4,255,-1)
synthetic('tiny-speck-support',t,fg=[[[.50,.50],[.50,.50]]])
t=np.zeros(shape,np.uint8)
synthetic('flat-no-object',t,fg=[[[.50,.50],[.52,.50]]])
t=np.zeros(shape,np.uint8); cv2.circle(t,(160,120),62,255,-1)
synthetic('no-background-samples',t,points=[[0,0],[1,0],[1,1],[0,1]],fg=[[[.5,.5],[.53,.5]]])
t=np.zeros(shape,np.uint8); cv2.circle(t,(160,0),65,255,-1)
synthetic('image-edge',t,points=[[.25,0],[.75,0],[.75,.40],[.25,.40]],fg=[[[.47,.08],[.53,.08]]])
t=np.zeros(shape,np.uint8); cv2.rectangle(t,(45,35),(275,205),255,-1)
for x,y in [(70+40*(i%5),65+37*(i//5)) for i in range(17)]: cv2.circle(t,(x,y),7,0,-1)
synthetic('seventeen-holes',t,fg=[[[.15,.5],[.18,.5]]])
cat=np.asarray(Image.open(ROOT/'assets/samples/chelsea.png').convert('RGB'))
scenes.append({'id':'existing-cat-head','kind':'real-other','image':cat,'truth':None,
               'points':[[0,0],[.89,0],[.96,.25],[.85,.85],[.68,1],[0,1]],
               'foreground':[[[.4,.2],[.5,.25]],[[.55,.65],[.58,.68]],[[.2,.55],[.25,.6]]],
               'anchor':[[[.4,.2],[.5,.25]]],'background':[[[.87,.65],[.90,.67]]], 'regions':{},
               'hintsOrigin':'manual source-only head strokes; no alpha truth'})
variants=[{'id':'baseline','mode':'baseline'},
          {'id':'more-iterations','mode':'baseline','iterations':15},
          {'id':'seed-1','mode':'baseline','seed':1},
          {'id':'seed-7','mode':'baseline','seed':7},
          {'id':'auto-core','mode':'auto-core'},
          {'id':'local-context','mode':'local-context'},
          {'id':'lab-colour','mode':'lab'},
          {'id':'user-anchor','mode':'user-anchor'},
          {'id':'user-fg','mode':'user-fg'},
          {'id':'user-fg-bg','mode':'user-fg-bg'}]
protected=sorted((ROOT/'worker/studio_worker').glob('*.py'))+[ROOT/'scripts/verify-r45-real-object-selection.py',
    HISTORY/'report.json',HISTORY/'FINDINGS.md',HISTORY/'protocol.json',ROOT/'assets/samples/coffee.png',ROOT/'assets/samples/chelsea.png']
before={relative(p):sha(p) for p in protected}
(RUN/'evidence').mkdir()
for p in [Path(__file__),ROOT/'worker/studio_worker/object_refine.py',ROOT/'worker/studio_worker/polygon_geometry.py',
          ROOT/'worker/studio_worker/polygon.py',ROOT/'scripts/verify-r45-real-object-selection.py',
          ROOT/'assets/samples/README.md',ROOT/'assets/samples/README-source.txt',ROOT/'assets/samples/source-metadata.py']:
    (RUN/'evidence'/p.name).write_bytes(p.read_bytes())
(RUN/'r45-original').mkdir()
for name in ('report.json','protocol.json','FINDINGS.md','review-overview.png','source.png'):
    (RUN/'r45-original'/name).write_bytes((HISTORY/name).read_bytes())
for c in r45.CASES:
    dest=RUN/'r45-original'/c['id']; dest.mkdir()
    for p in (HISTORY/c['id']).glob('*'):
        if p.is_file() and (p.suffix=='.json' or p.name in ('diagnostic-raw-grabcut-foreground.png','v2-alpha.png','v2-result-outline.png')):
            (dest/p.name).write_bytes(p.read_bytes())
protocol={'frozenBeforeInference':now(),'variants':variants,'seed':0,'iterations':5,'threads':1,
          'explicitRadiusRule':'max(1, round(min(height,width)*0.0075))',
          'automaticCoreRule':'hard foreground at distanceTransform(inside) >= 0.65 * max distance',
          'localContextRule':'bounding box of original lasso plus max(16,ceil(max edge*0.25)); no resize',
          'postprocessing':'EXACT product._contour_polygon(preserve_holes=True); no fallback, fill or closing',
          'realQualityPassed':None,'groundTruth':'synthetics only; sparse real probes are not pixel/alpha truth',
          'scenes':[{k:v for k,v in s.items() if k not in ('image','truth')}|{'shape':list(s['image'].shape),'hasTruth':s['truth'] is not None} for s in scenes]}
dump(RUN/'protocol.json',protocol)
report={'run':relative(RUN),'startedAt':now(),'realQualityPassed':None,'protectedHashesBefore':before,
        'scriptSha256':sha(__file__),'protocolSha256':sha(RUN/'protocol.json'),
        'runtime':{'python':sys.version,'opencv':cv2.__version__,'numpy':np.__version__,'pillow':PIL.__version__,
                   'cpuOnly':True,'threads':cv2.getNumThreads(),'opencl':cv2.ocl.useOpenCL(),'platform':platform.platform()},
        'cases':[]}
(RUN/'opencv-build.txt').write_text(cv2.getBuildInformation(),encoding='utf-8')
print('RUN='+str(RUN),flush=True)
font=ImageFont.truetype('C:/Windows/Fonts/arial.ttf',14)

def panel(image,title):
    p=Image.new('RGB',(image.width,image.height+44),'#17212d'); p.paste(image,(0,44))
    ImageDraw.Draw(p).text((8,5),title,font=font,fill='white'); return p

def mosaic(images,columns):
    w=max(i.width for i in images); h=max(i.height for i in images)
    out=Image.new('RGB',(w*columns,h*((len(images)+columns-1)//columns)),'#17212d')
    for i,im in enumerate(images): out.paste(im,((i%columns)*w,(i//columns)*h))
    return out

def composite(image,mask):
    a=mask.astype(np.float32)/255
    return Image.fromarray(np.rint(image*a[...,None]+np.full_like(image,240)*(1-a[...,None])).astype(np.uint8))

def hint_view(scene,fg,bg):
    a=scene['image'].copy(); a[fg]=[70,255,80]; a[bg]=[255,45,170]
    rough,_=raster_rough(scene['points'],a.shape[:2]); cv2.polylines(a,[rough],True,(0,210,255),1)
    return Image.fromarray(a)

def product_baseline(scene,folder):
    captured={}
    def trace(frame,event,arg):
        if frame.f_code.co_filename==product.__file__ and frame.f_code.co_name=='refine_polygon' and event=='return':
            for key in ('foreground','mask','bgd','fgd'):
                if key in frame.f_locals: captured[key]=frame.f_locals[key].copy()
        return trace
    cv2.setRNGSeed(0); start=time.perf_counter(); result={}
    sys.settrace(trace)
    try: result['selection']=product.refine_polygon(scene['image'],scene['points'],preserve_holes=True); result['status']='accepted'
    except WorkerError as exc: result['status']=exc.code
    finally: sys.settrace(None)
    result['tracedWallMs']=(time.perf_counter()-start)*1000
    if 'foreground' in captured:
        save(folder/'production-raw.png',captured['foreground'])
        result['rawSha256']=arr_sha(captured['foreground']); result['rawMetrics']=pixel_metrics(captured['foreground'],scene)
    dump(folder/'production-baseline.json',result)
    return result,captured

def experiment(scene,variant,folder):
    start=time.perf_counter(); image=scene['image']; h,w=image.shape[:2]
    rough,inside=raster_rough(scene['points'],(h,w)); mode=variant['mode']
    fg=np.zeros((h,w),bool); bg=np.zeros((h,w),bool); radius=max(1,round(min(h,w)*.0075))
    result={'variant':variant,'status':'running','hasRealGroundTruth':False,'stages':[],'seed':variant.get('seed',0),
            'iterations':variant.get('iterations',5),'hintRadius':radius,'postprocessorHash':before['worker/studio_worker/object_refine.py']}
    raw=None; alpha=None
    try:
        # Exact product preconditions retained before user seeds, so flat/no-background cases still reject.
        if inside.sum()<16 or inside.sum()==inside.size: raise WorkerError('OBJECT_NOT_FOUND')
        gray=cv2.cvtColor(image,cv2.COLOR_RGB2GRAY)
        if float(gray[inside].std())<product.MIN_CONTRAST and float(image[inside].std(axis=0).max())<product.MIN_CONTRAST:
            raise WorkerError('OBJECT_NOT_FOUND')
        if mode=='auto-core':
            dt=cv2.distanceTransform(inside.astype(np.uint8),cv2.DIST_L2,5); fg=dt>=dt.max()*.65
        elif mode.startswith('user-'):
            fg=strokes((h,w),scene['anchor'] if mode=='user-anchor' else scene['foreground'],radius)
            if np.any(fg&~inside): raise WorkerError('EXPERIMENT_FOREGROUND_OUTSIDE_LASSO')
            if mode=='user-fg-bg': bg=strokes((h,w),scene['background'],radius)
            if np.any(fg&bg): raise WorkerError('EXPERIMENT_CONFLICTING_HINTS')
        mask=np.where(inside,cv2.GC_PR_FGD,cv2.GC_BGD).astype(np.uint8)
        mask[fg]=cv2.GC_FGD; mask[bg]=cv2.GC_BGD
        save(folder/'initial-labels.png',mask*85)
        save(folder/'foreground-hints.png',fg.astype(np.uint8)*255); save(folder/'background-hints.png',bg.astype(np.uint8)*255)
        hint_view(scene,fg,bg).save(folder/'input-hints.png')
        result['hintPixels']={'fg':int(fg.sum()),'bg':int(bg.sum())}
        box=(0,0,w,h)
        if mode=='local-context':
            x,y,bw,bh=cv2.boundingRect(rough); pad=max(16,int(np.ceil(max(bw,bh)*.25)))
            box=(max(0,x-pad),max(0,y-pad),min(w,x+bw+pad),min(h,y+bh+pad))
        l,t,r,b=box; result['analysisBox']=list(box)
        work=cv2.cvtColor(image,cv2.COLOR_RGB2LAB if mode=='lab' else cv2.COLOR_RGB2BGR)[t:b,l:r].copy()
        workmask=mask[t:b,l:r].copy(); bgd=np.zeros((1,65),np.float64); fgd=np.zeros((1,65),np.float64)
        cv2.setRNGSeed(result['seed']); solve_ms=0
        for iteration in range(result['iterations']):
            tick=time.perf_counter()
            cv2.grabCut(work,workmask,None,bgd,fgd,1,cv2.GC_INIT_WITH_MASK if iteration==0 else cv2.GC_EVAL)
            solve_ms+=(time.perf_counter()-tick)*1000
            raw=np.zeros((h,w),np.uint8)
            raw[t:b,l:r]=np.where((workmask==cv2.GC_FGD)|(workmask==cv2.GC_PR_FGD),255,0).astype(np.uint8)
            save(folder/f'iteration-{iteration+1:02d}-raw.png',raw)
            np.savez(folder/f'iteration-{iteration+1:02d}-models.npz',bgd=bgd,fgd=fgd)
            result['stages'].append({'iteration':iteration+1,'sha256':arr_sha(raw),**pixel_metrics(raw,scene)})
        result['solveWallMs']=solve_ms
        save(folder/'raw.png',raw)
        opened=cv2.morphologyEx(raw,cv2.MORPH_OPEN,np.ones((3,3),np.uint8)); save(folder/'opened.png',opened)
        result['raw']=pixel_metrics(raw,scene); result['opened']=pixel_metrics(opened,scene)
        result['openingRemovedPixels']=int(((raw>0)&(opened==0)).sum())
        # The existing strict product function is called unmodified, including support/area/topology limits.
        tick=time.perf_counter()
        try:
            outer,ratio,holes=product._contour_polygon(raw,rough,reference_area=w*h,preserve_holes=True)
            result['productContourStatus']='accepted'
        except WorkerError as exc:
            result['productContourStatus']=exc.code
            result['geometryDiagnostic']=geometry_audit(opened,rough)
            raise
        finally: result['contourWallMs']=(time.perf_counter()-tick)*1000
        assert geometry.valid_topology(outer,holes)
        result['selection']={'points':outer,'holes':holes,'areaRatio':ratio,'validTopology':True}
        selected={'kind':'POLYGON','version':2,'inverted':False,'feather':0,'points':outer,'holes':holes}
        alpha=np.rint(PolygonMask(selected,w,h).weights(w,h,0,h)*255).astype(np.uint8)
        save(folder/'product-polygon-alpha.png',alpha)
        result['polygon']=pixel_metrics((alpha>=128).astype(np.uint8)*255,scene)
        result['polygonAddedVsOpened']=int(((alpha>=128)&(opened==0)).sum())
        result['polygonLostVsOpened']=int(((alpha<128)&(opened>0)).sum())
        corefg=cv2.erode(fg.astype(np.uint8),np.ones((3,3),np.uint8))>0
        corebg=cv2.erode(bg.astype(np.uint8),np.ones((3,3),np.uint8))>0
        missed=int((corefg&(alpha<128)).sum()); leaked=int((corebg&(alpha>=128)).sum())
        result['promptPreservation']={'foregroundCore':int(corefg.sum()),'foregroundCoreLost':missed,
                                      'backgroundCore':int(corebg.sum()),'backgroundCoreAdded':leaked}
        result['status']='EXPERIMENT_PROMPT_NOT_PRESERVED' if mode.startswith('user-') and (missed or leaked) else 'accepted'
        Image.fromarray(np.dstack([image,alpha])).save(folder/'diagnostic-polygon-rgba.png')
        composite(image,alpha).save(folder/'diagnostic-on-gray.png')
    except WorkerError as exc: result['status']=exc.code
    result['wallMs']=(time.perf_counter()-start)*1000
    # Raw masks are diagnostic, never a fallback or an accepted output.
    panes=[panel(hint_view(scene,fg,bg),'Input: cyan lasso; green FG; pink BG')]
    if raw is not None:
        panes.append(panel(composite(image,raw),'Raw GrabCut (diagnostic only)'))
        panes.append(panel(composite(image,opened),'3x3 opening (diagnostic only)'))
    if alpha is not None:
        panes.append(panel(composite(image,alpha),variant['id']+': '+result['status']+'\nStrict product polygon raster'))
    else:
        failed=Image.new('RGB',(w,h),'#2c2530'); ImageDraw.Draw(failed).text((10,20),result['status'],font=font,fill='#ffb394')
        panes.append(panel(failed,variant['id']+': no polygon'))
    mosaic(panes,2).save(folder/'stages.png')
    dump(folder/'result.json',result)
    return result,raw,alpha

for scene in scenes:
    folder=RUN/scene['id']; folder.mkdir(); save(folder/'source.png',scene['image'])
    if scene['truth'] is not None: save(folder/'truth.png',scene['truth'])
    rough,inside=raster_rough(scene['points'],scene['image'].shape[:2]); save(folder/'rough.png',inside.astype(np.uint8)*255)
    baseline,captured=product_baseline(scene,folder)
    entry={'id':scene['id'],'kind':scene['kind'],'hasAlphaTruth':False,'hasBinaryTruth':scene['truth'] is not None,
           'sourcePixelsSha256':arr_sha(scene['image']),'productionBaseline':baseline,'variants':[]}
    if scene['kind']=='real-coffee':
        oldraw=np.asarray(Image.open(HISTORY/scene['id']/'diagnostic-raw-grabcut-foreground.png'))
        entry['matchesOriginalR45Raw']=np.array_equal(oldraw,captured.get('foreground'))
        assert entry['matchesOriginalR45Raw'],'Baseline raw differs from original R45'
    selected_variants=variants if scene['kind']=='real-coffee' else [v for v in variants if v['id'] in ('baseline','auto-core','local-context','user-fg','user-fg-bg')]
    summary_images=[]
    for variant in selected_variants:
        vf=folder/variant['id']; vf.mkdir()
        rec,raw,alpha=experiment(scene,variant,vf)
        if variant['id']=='baseline':
            rec['exactProductionMatch']=rec['status']==baseline['status'] and (raw is None or np.array_equal(raw,captured.get('foreground')))
            if rec['status']=='accepted': rec['exactProductionMatch'] &= rec['selection']['points']==baseline['selection'][0] and rec['selection']['holes']==baseline['selection'][2]
            assert rec['exactProductionMatch'],'Split iteration protocol differs from product'
            dump(vf/'result.json',rec)
        entry['variants'].append(rec)
        display=composite(scene['image'],alpha if alpha is not None else raw) if alpha is not None or raw is not None else Image.fromarray(scene['image'])
        label=variant['id']+' | '+rec['status']
        if alpha is None: label+='\nRAW ONLY / NO ACCEPTED POLYGON'
        summary_images.append(panel(display,label))
        brief={'case':scene['id'],'variant':variant['id'],'status':rec['status'],'ms':round(rec['wallMs'],1)}
        if 'raw' in rec:
            brief['regions']={k:round(v['fraction'],3) for k,v in rec.get('polygon',rec['raw'])['regions'].items() if k in ('handle_material','cup_body','cup_lower_body','saucer_below_cup','saucer_left_inside_cup_lasso','spoon_inside_cup_lasso')}
            if 'truth' in rec.get('polygon',rec['raw']): brief['truth']=rec.get('polygon',rec['raw'])['truth']
        print(json.dumps(brief),flush=True)
    mosaic(summary_images,2).save(folder/'variant-overview.png')
    report['cases'].append(entry); dump(RUN/'report.json',report)
report['finishedAt']=now(); report['totalWallMs']=(time.perf_counter()-START)*1000
report['protectedHashesAfter']={relative(p):sha(p) for p in protected}
report['protectedInputsUnchanged']=before==report['protectedHashesAfter']
report['allBaselinesMatched']=all(v['exactProductionMatch'] for c in report['cases'] for v in c['variants'] if v['variant']['id']=='baseline')
report['status']='evidence-collected-not-photo-quality-pass'
report['writeBoundary']={'pythonAuditOnly':True,'nativeIOExplicitPathsWithinRun':True,'networkOrSubprocessAllowed':False,'observed':sorted(WRITES)}
dump(RUN/'report.json',report)
manifest={p.relative_to(RUN).as_posix():{'sha256':sha(p),'bytes':p.stat().st_size} for p in RUN.rglob('*') if p.is_file()}
dump(RUN/'manifest.json',manifest)
assert report['protectedInputsUnchanged'],'Protected files changed concurrently; inspect hashes before trusting snapshot'
print(json.dumps({'run':str(RUN),'protectedInputsUnchanged':report['protectedInputsUnchanged'],'allBaselinesMatched':report['allBaselinesMatched'],'totalWallMs':report['totalWallMs']}),flush=True)
