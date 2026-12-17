"""Read-only follow-up of R46 run: model initialization, repeat/jitter checks, geometry cause.
Usage: .venv/Scripts/python.exe -B -X utf8 scripts/r46-object-hint-verification.py
Outputs only a new .run/r46-object-verification-* directory; no product changes.
"""
import sys
sys.dont_write_bytecode=True
import hashlib,importlib.util,json,os,time,uuid
from collections import Counter
from datetime import datetime,timezone
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
SOURCE=ROOT/'.run/r46-object-hints-20261205T150536Z-8f9f72ac'
sp=importlib.util.spec_from_file_location('r45_readonly',ROOT/'scripts/verify-r45-real-object-selection.py')
r45=importlib.util.module_from_spec(sp);sp.loader.exec_module(r45)
RUN=ROOT/'.run'/('r46-object-verification-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'-'+uuid.uuid4().hex[:8])
r45.no_links(RUN); RUN.mkdir(); os.chdir(RUN); observed=r45.restrict_writes(RUN)
(RUN/'temp').mkdir()
for key in ('TEMP','TMP','TMPDIR','MPLCONFIGDIR','XDG_CACHE_HOME'): os.environ[key]=str(RUN/'temp')
import tempfile
tempfile.tempdir=str(RUN/'temp')
sys.path.insert(0,str(ROOT/'worker'))
import cv2,numpy as np
from PIL import Image,ImageDraw,ImageFont
from studio_worker.polygon import PolygonMask
from studio_worker import polygon_geometry as geometry
from studio_worker.errors import WorkerError
# Execute the exact saved product snapshot, immune to concurrent R46 product edits.
sp=importlib.util.spec_from_file_location('studio_worker.r46_frozen_object_refine',SOURCE/'evidence/object_refine.py')
product=importlib.util.module_from_spec(sp);sp.loader.exec_module(product)
cv2.setNumThreads(1);cv2.ocl.setUseOpenCL(False)
def sha(path): return hashlib.sha256(Path(path).read_bytes()).hexdigest()
def dump(path,obj): Path(path).write_text(json.dumps(obj,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
def save(path,a): Image.fromarray(a.astype(np.uint8)).save(path)
def arrsha(a): return hashlib.sha256(a.tobytes()).hexdigest()
base=json.loads((SOURCE/'report.json').read_text(encoding='utf-8-sig'))
protocol=json.loads((SOURCE/'protocol.json').read_text(encoding='utf-8-sig'))
assert sha(ROOT/'worker/studio_worker/polygon_geometry.py')==base['protectedHashesBefore']['worker/studio_worker/polygon_geometry.py']
assert sha(ROOT/'worker/studio_worker/polygon.py')==base['protectedHashesBefore']['worker/studio_worker/polygon.py']
(RUN/'runner.py').write_bytes(Path(__file__).read_bytes())
report={'sourceRun':str(SOURCE),'sourceReportSha256':sha(SOURCE/'report.json'),
        'snapshotObjectRefineSha256':sha(SOURCE/'evidence/object_refine.py'),'scriptSha256':sha(__file__),
        'realQualityPassed':None,'initialization':[],'robustness':[],'geometry':{},
        'timing':'wall-clock raw solver plus unchanged contour conversion; image/JSON writes excluded'}
print('RUN='+str(RUN),flush=True)

def hints(scene,radius,dx=0,dy=0):
    h,w=scene['shape'][:2]; outputs=[]
    for key in ('foreground','background'):
        m=np.zeros((h,w),np.uint8)
        for segment in scene[key]:
            p=np.rint(np.array(segment)*[w-1,h-1]).astype(np.int32)+[dx,dy]
            for a,b in zip(p,p[1:]):cv2.line(m,tuple(a),tuple(b),255,2*radius+1)
            for a in p:cv2.circle(m,tuple(a),radius,255,-1)
        outputs.append(m>0)
    return outputs

def metrics(alpha,scene):
    out={}
    for key,box in scene['regions'].items():
        l,t,r,b=box; out[key]=float((alpha[t:b,l:r]>=128).mean())
    return out

for scene in protocol['scenes'][:3]:
    image=np.asarray(Image.open(SOURCE/scene['id']/'source.png')); h,w=image.shape[:2]
    inside=np.asarray(Image.open(SOURCE/scene['id']/'rough.png'))>0
    fg,bg=hints(scene,3)
    masks=[np.where(inside,3,0).astype(np.uint8) for _ in range(3)]
    masks[1][fg]=1; masks[2][fg]=1; masks[2][bg]=0
    models=[]; record={'id':scene['id'],'variants':[]}
    for name,mask in zip(('baseline','user-fg','user-fg-bg'),masks):
        bmodel=np.zeros((1,65),np.float64);fmodel=np.zeros((1,65),np.float64)
        cv2.setRNGSeed(0); tick=time.perf_counter()
        cv2.grabCut(cv2.cvtColor(image,cv2.COLOR_RGB2BGR),mask,None,bmodel,fmodel,0,cv2.GC_INIT_WITH_MASK)
        rec={'id':name,'ms':(time.perf_counter()-tick)*1000,'backgroundNonzero':int(np.count_nonzero(bmodel)),
             'foregroundNonzero':int(np.count_nonzero(fmodel)),'backgroundHash':arrsha(bmodel),'foregroundHash':arrsha(fmodel)}
        models.append((bmodel.copy(),fmodel.copy())); record['variants'].append(rec)
        np.savez(RUN/(scene['id']+'-'+name+'-initial-models.npz'),bgd=bmodel,fgd=fmodel,mask=mask)
    record['foregroundOnlyInitialModelsExactlyEqualBaseline']=all(np.array_equal(a,b) for a,b in zip(models[0],models[1]))
    record['explicitBgInitialModelsEqualBaseline']=all(np.array_equal(a,b) for a,b in zip(models[0],models[2]))
    # Descriptive colour overlap, not a GMM posterior or semantic/quality score.
    bins=image//16; codes=bins[...,0].astype(np.int32)*256+bins[...,1].astype(np.int32)*16+bins[...,2]
    known=np.unique(codes[~inside]); record['coarseColourBins16ObservedInOutsideLasso']={}
    for key in ('cup_white_rim','cup_body','handle_material'):
        l,t,r,b=scene['regions'][key]; record['coarseColourBins16ObservedInOutsideLasso'][key]=float(np.isin(codes[t:b,l:r],known).mean())
    report['initialization'].append(record)
    print(json.dumps({'initialization':record}),flush=True)

# Paired robustness probes were specified before this second inference phase.
trials=[{'name':'repeat-default','seed':0,'radius':3}, {'name':'seed-1','seed':1,'radius':3},
        {'name':'seed-7','seed':7,'radius':3},{'name':'radius-1','seed':0,'radius':1},
        {'name':'radius-5','seed':0,'radius':5},{'name':'jitter-plus2','seed':0,'radius':3,'dx':2,'dy':2},
        {'name':'jitter-minus2','seed':0,'radius':3,'dx':-2,'dy':-2},
        {'name':'mirror-horizontal','seed':0,'radius':3,'mirror':True}]
dump(RUN/'verification-protocol.json',{'trials':trials,'cases':['cup-with-handle','handle-detail'],
      'promptOrigin':'unmodified first-run hints; radius/jitter/mirror variations are robustness probes, not selected best results',
      'frozenAt':datetime.now(timezone.utc).isoformat(),'postprocess':'unchanged frozen production snapshot'})
for scene in protocol['scenes'][1:3]:
    image=np.asarray(Image.open(SOURCE/scene['id']/'source.png'));h,w=image.shape[:2]
    rough=np.rint(np.array(scene['points'])*[w-1,h-1]).astype(np.int32)
    inside=np.asarray(Image.open(SOURCE/scene['id']/'rough.png'))>0
    for trial in trials:
        folder=RUN/(scene['id']+'-'+trial['name']);folder.mkdir()
        fg,bg=hints(scene,trial['radius'],trial.get('dx',0),trial.get('dy',0))
        rec={'case':scene['id'],'trial':trial,'status':'running'}
        assert not np.any(fg&~inside) and not np.any(fg&bg)
        mask=np.where(inside,3,0).astype(np.uint8);mask[fg]=1;mask[bg]=0
        if trial.get('mirror'):
            work=image[:,::-1].copy();mask=mask[:,::-1].copy();fg=fg[:,::-1];bg=bg[:,::-1]
            localrough=rough.copy();localrough[:,0]=w-1-localrough[:,0]
        else:work=image;localrough=rough
        bmodel=np.zeros((1,65),np.float64);fmodel=np.zeros((1,65),np.float64)
        cv2.setRNGSeed(trial['seed']);tick=time.perf_counter()
        cv2.grabCut(cv2.cvtColor(work,cv2.COLOR_RGB2BGR),mask,None,bmodel,fmodel,5,cv2.GC_INIT_WITH_MASK)
        raw=np.where((mask==1)|(mask==3),255,0).astype(np.uint8)
        rec['solverMs']=(time.perf_counter()-tick)*1000
        try:
            tick=time.perf_counter();outer,ratio,holes=product._contour_polygon(raw,localrough,reference_area=w*h,preserve_holes=True)
            rec['contourMs']=(time.perf_counter()-tick)*1000
            selected={'kind':'POLYGON','version':2,'inverted':False,'feather':0,'points':outer,'holes':holes}
            alpha=np.rint(PolygonMask(selected,w,h).weights(w,h,0,h)*255).astype(np.uint8)
            fgcore=cv2.erode(fg.astype(np.uint8),np.ones((3,3),np.uint8))>0
            bgcore=cv2.erode(bg.astype(np.uint8),np.ones((3,3),np.uint8))>0
            lost=int((fgcore&(alpha<128)).sum());added=int((bgcore&(alpha>=128)).sum())
            rec.update(status='EXPERIMENT_PROMPT_NOT_PRESERVED' if lost or added else 'accepted',
                       fgCoreLost=lost,bgCoreAdded=added,holeCount=len(holes),validTopology=geometry.valid_topology(outer,holes))
            if trial.get('mirror'): alpha=alpha[:,::-1];raw=raw[:,::-1]
            save(folder/'polygon-alpha.png',alpha);rec['regions']=metrics(alpha,scene)
            original=np.asarray(Image.open(SOURCE/scene['id']/'user-fg-bg/product-polygon-alpha.png'))
            rec['differentAlphaPixelsFromOriginal']=int((alpha!=original).sum())
            if trial['name']=='repeat-default': assert np.array_equal(alpha,original)
        except WorkerError as exc: rec['status']=exc.code
        save(folder/'raw.png',raw);dump(folder/'result.json',rec);report['robustness'].append(rec)
        print(json.dumps({'case':scene['id'],'trial':trial['name'],'status':rec['status'],'handle':rec.get('regions',{}).get('handle_material'),'holes':rec.get('holeCount'),'delta':rec.get('differentAlphaPixelsFromOriginal')}),flush=True)

# Explain place-setting rejection without changing a pixel or relaxing topology.
opened=np.asarray(Image.open(SOURCE/'place-setting/baseline/opened.png'))
contours,hierarchy=cv2.findContours(opened,cv2.RETR_TREE,cv2.CHAIN_APPROX_NONE);links=hierarchy[0]
oi=max((i for i,v in enumerate(links) if v[3]==-1),key=lambda i:cv2.contourArea(contours[i]))
holes=[contours[i] for i,v in enumerate(links) if v[3]==oi and cv2.contourArea(contours[i])>=4]
holes.sort(key=lambda c:cv2.contourArea(c),reverse=True);ring=holes[0]
approx=cv2.approxPolyDP(ring,max(.15,cv2.arcLength(ring,True)*.003),True).reshape(-1,2)
pts=[[round(float(x)/599,6),round(float(y)/399,6)] for x,y in approx]
intersections=[]
segments=geometry.edges(pts)
for i,(a,b) in enumerate(segments):
    for j in range(i+1,len(segments)):
        if j==i+1 or (i==0 and j==len(segments)-1): continue
        if geometry.intersects(a,b,*segments[j]): intersections.append({'edges':[i,j],'pixels':[approx[i].tolist(),approx[(i+1)%len(pts)].tolist(),approx[j].tolist(),approx[(j+1)%len(pts)].tolist()]})
duplicates=[{'point':list(k),'count':v} for k,v in Counter(map(tuple,ring.reshape(-1,2).tolist())).items() if v>1]
report['geometry']={'placeSettingLargestHoleArea':float(cv2.contourArea(ring)),'holeCount':len(holes),
                    'rawContourDuplicateVertices':duplicates,'fraction003NonadjacentIntersections':intersections,
                    'rawHoleSimple':geometry.simple([[float(x)/599,float(y)/399] for x,y in ring.reshape(-1,2)]),
                    'noContourFixOrFallbackApplied':True}
img=np.asarray(Image.open(SOURCE/'place-setting/source.png')).copy()
cv2.drawContours(img,[ring],-1,(255,45,180),1)
for item in intersections:
    for x,y in item['pixels']: cv2.circle(img,(x,y),4,(60,255,80),1)
save(RUN/'place-setting-invalid-hole.png',img)
report['originalManifestValid']=all(sha(SOURCE/path)==meta['sha256'] for path,meta in json.loads((SOURCE/'manifest.json').read_text()).items())
report['sourceReportStillSame']=sha(SOURCE/'report.json')==report['sourceReportSha256']
report['status']='verified-evidence-not-quality-pass'
dump(RUN/'report.json',report)
dump(RUN/'manifest.json',{p.relative_to(RUN).as_posix():{'sha256':sha(p),'bytes':p.stat().st_size} for p in RUN.rglob('*') if p.is_file()})
print(json.dumps({'run':str(RUN),'originalManifestValid':report['originalManifestValid'],'geometry':report['geometry']}),flush=True)
