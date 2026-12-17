"""Compare frozen pre-fix selection and current selection on chromatic boundaries."""
import argparse, hashlib, importlib.machinery, importlib.util, json, sys, time, uuid
from pathlib import Path
import cv2
import numpy as np
from PIL import Image, ImageDraw
ROOT=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(ROOT/'worker'),str(ROOT/'worker/tests')]
from studio_worker import object_refine
from studio_worker.errors import WorkerError
from test_r43_object_color import COLOURS, scene, iou
parser=argparse.ArgumentParser()
parser.add_argument('--baseline-source',required=True)
args=parser.parse_args()
baseline=(ROOT/args.baseline_source).resolve()
loader=importlib.machinery.SourceFileLoader('studio_worker.object_refine_color_baseline',str(baseline))
spec=importlib.util.spec_from_loader(loader.name,loader)
old=importlib.util.module_from_spec(spec);spec.loader.exec_module(old)
def sha(path):
    with Path(path).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
run=ROOT/'.run'/('r43-color-selection-quality-'+str(uuid.uuid4()));run.mkdir()
(run/'runner.py').write_bytes(Path(__file__).read_bytes())
report={'status':'running','scope':'Synthetic equal-luminance chromatic boundaries; not natural-photo quality acceptance',
        'baselineSource':str(baseline),'baselineSourceSha256':sha(baseline),
        'sourceHashes':{str(p.relative_to(ROOT)).replace('\\','/'):sha(p) for p in [ROOT/'worker/studio_worker/object_refine.py',ROOT/'worker/tests/test_r43_object_color.py']},
        'cases':[],'limits':['Single outer contour, no holes, disjoint objects, hair or transmission guarantees',
                           'Synthetic fixtures; no ordinary-user or independent human acceptance']}
def save():
    (run/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(run,flush=True);save()
try:
    tiles=[]
    cases=[(f'pair-{i+1}'+('-reversed' if swap else ''),*(colors[::-1] if swap else colors),False)
           for i,colors in enumerate(COLOURS) for swap in [False,True]]
    cases += [('local-pair-'+str(i+1),*colors,True) for i,colors in enumerate(COLOURS[:2])]
    for name,fg,bg,large in cases:
        arr,rough,truth=scene(fg,bg,large); image=Image.fromarray(arr)
        item={'id':name,'size':list(image.size),'foreground':fg,'background':bg,'grayStd':float(cv2.cvtColor(arr,cv2.COLOR_RGB2GRAY).std()),'rough':rough}
        for label,module in [('baseline',old),('current',object_refine)]:
            cv2.setRNGSeed(0); started=time.monotonic()
            try:
                contour,ratio=module._refine_photo(image,rough)
                item[label]={'points':contour,'areaRatio':ratio,'iou':iou(contour,truth)}
            except WorkerError as exc:
                item[label]={'error':exc.code}
            item[label]['seconds']=time.monotonic()-started
        minimum=.97 if large else .98
        item['passed']=item['current'].get('iou',0)>=minimum
        report['cases'].append(item);save()
        assert item['passed'],item
        if large:
            box=object_refine._analysis_box(image.size,rough)
        else: box=(0,0,image.width,image.height)
        tile=Image.new('RGB',(600,272),'#242424');d=ImageDraw.Draw(tile)
        for index,(title,points) in enumerate([('Rough lasso',rough),('Refined contour',item['current']['points'])]):
            visual=image.copy();draw=ImageDraw.Draw(visual)
            xy=[tuple(p) for p in np.rint(np.array(points)*(np.array(image.size)-1)).astype(int)]
            draw.line(xy+[xy[0]],fill='white',width=1)
            crop=visual.crop(box);crop.thumbnail((300,240))
            if large:crop=crop.resize((240,240),Image.Resampling.NEAREST)
            tile.paste(crop,(index*300,32));d.text((index*300+8,8),name+' | '+title,fill='white')
            visual.close();crop.close()
        tile.save(run/(name+'.png'));tiles.append(tile);image.close()
    sheet=Image.new('RGB',(1200,4*272),'#242424')
    for i,tile in enumerate(tiles):sheet.paste(tile,((i%2)*600,(i//2)*272));tile.close()
    sheet.save(run/'comparison.png');sheet.close()
    report['status']='passed'
except Exception as exc:
    report['status']='failed';report['error']=repr(exc);raise
finally:
    report['finishedAt']=time.time();save()
print(json.dumps({'report':str(run/'report.json'),'status':report['status'],'cases':len(report['cases'])}))
