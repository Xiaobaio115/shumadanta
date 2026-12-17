"""Read-only analysis of R59 full-frame receipts; no product execution or candidates.
Writes analytical receipts and native registered ISO-pair sheets under r59-detail.
"""
from __future__ import annotations
import ast, hashlib, importlib.util, json, math, sys
from datetime import datetime
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw
ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'verification/r59-detail'
def sha(p):
    with Path(p).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def read(p):return json.loads(Path(p).read_text('utf8'))
def write(p,d):Path(p).write_text(json.dumps(d,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
def rel(p):return Path(p).resolve().relative_to(ROOT).as_posix()
def ast_function(path,name):
    tree=ast.parse(Path(path).read_text('utf-8-sig'))
    return next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name==name)
def node_hash(n):return hashlib.sha256(ast.dump(n,include_attributes=False).encode()).hexdigest()
def sheet(path,images,labels):
    w,h=images[0].size;canvas=Image.new('RGB',(len(images)*w+12*(len(images)-1),h+32),'#202225');d=ImageDraw.Draw(canvas)
    for i,(im,label) in enumerate(zip(images,labels)):
        canvas.paste(im,(i*(w+12),32));d.text((i*(w+12)+4,9),label,fill='white')
    canvas.save(path);canvas.close()

def main():
    report=read(OUT/'report.json');protocol=read(OUT/'protocol.json')
    assert report['status']=='computed-awaiting-visual-review', report['status']
    r43=ROOT/'.run/r43-raw-detail-e862ad83-5b50-4bee-9180-0de63a5e0486'
    old=r43/'source/studio_worker/creative.py';current=OUT/'source/studio_worker/creative.py'
    old_apply=ast_function(old,'apply_detail');new_apply=ast_function(current,'apply_detail')
    old_loop=next(n for n in old_apply.body if isinstance(n,ast.For))
    new_loop=next(n for n in new_apply.body if isinstance(n,ast.For))
    lineage={'historicalCreative':{'path':rel(old),'sha256':sha(old)},
             'currentCreative':{'path':rel(current),'sha256':sha(current)},
             'denoiseClarityLoopAstEqual':node_hash(old_loop)==node_hash(new_loop),
             'dependenciesAstEqual':{name:node_hash(ast_function(old,name))==node_hash(ast_function(current,name))
                                     for name in ['_box','_smooth','_filtered','_linear','_encode','_alpha','tiles']},
             'applyDetailDifference':'Current adds optional colorDenoise before the unchanged denoise/clarity loop; all R59 recipes leave colorDenoise off.',
             'rootCauses':[
                 {'operator':'denoise .35','operation':'per-channel linear-light 3x3 median, blend 0.65*input+0.35*median',
                  'consequence':'Thin ridges/isolated low-contrast hair or feather details can be classified like speckle; no texture or noise confidence gate.',
                  'radiusNote':'Full-size-derived radius is ignored by median branch; actual median support is fixed 3x3, not radius 9/12 blur.'},
                 {'operator':'clarity .30','operation':'F=three repeated box blurs, radius=min(16,max(1,round_half_up(min(size)*.003))); T=clip(2*I-F,0,1); out=.7*I+.3*T in linear RGB',
                  'consequence':'Unclipped residual gains 1.3 for any high-frequency signal, including noise. Broad edge residual can create light/dark bands; clip before blend changes highlight/shadow response.',
                  'support':'Three radius-r box filters need 3r context. No noise rejection or local edge overshoot bound.'}],
             'smallestRepairDirections':[
                 'Preserve the existing operator as version 1 for saved recipes. Introduce an explicit new detail method/version before changing output semantics.',
                 'For a bounded next denoise experiment, restrict median correction using a frozen local structure/confidence gate; require both noisy smooth-region benefit and thin-texture non-regression.',
                 'For a bounded next clarity experiment, gate noisy residuals and limit edge overshoot. Reducing strength alone cannot distinguish wanted detail from noise.',
                 'No candidate run or product patch in R59; directions are hypotheses, not proven fixes. Keep quality unaccepted.']}
    write(OUT/'cause-analysis.json',lineage)
    historical_raw=[]
    old_report=read(r43/'report.json')
    for old_sample in old_report['samples']:
        current_sample=next(s for s in report['samples'] if s['id']==old_sample['id'])
        entry={'id':old_sample['id'], 'neutralFullPixelsEqual':current_sample['results']['neutral']['image']['pixelsSha256']==old_sample['neutral']['pixelsSha256'], 'roiComparisons':[]}
        for roi in current_sample['rois']:
            old_sheet=r43/(old_sample['id']+'-'+roi['name']+'-detail.png')
            expected=next(a['sha256'] for a in old_report['artifacts'] if a['path']==rel(old_sheet))
            assert sha(old_sheet)==expected
            with Image.open(old_sheet) as im:
                w=roi['box'][2]-roi['box'][0];h=roi['box'][3]-roi['box'][1]
                equal={}
                for i,v in enumerate(['neutral','denoise','clarity']):
                    with Image.open(OUT/'crops'/(old_sample['id']+'-'+roi['name']+'-'+v+'.png')) as current_crop:
                        equal[v]=im.crop((i*(w+12),32,i*(w+12)+w,32+h)).convert('RGB').tobytes()==current_crop.convert('RGB').tobytes()
                entry['roiComparisons'].append({'roi':roi['name'],'historicalSheet':rel(old_sheet),'historicalSha256':sha(old_sheet),'pixelsEqual':equal})
        historical_raw.append(entry)
    write(OUT/'historical-raw-comparison.json',historical_raw)
    rows=[]
    for sample in report['samples']:
        for roi in sample['rois']:
            m=roi['metrics'];base=m['neutral']['lumaAdjacentAbsMean']
            rows.append({'sample':sample['id'],'roi':roi['name'],'box':roi['box'],
                         'denoiseAdjacentRatio':m['denoise']['lumaAdjacentAbsMean']/base if base else None,
                         'clarityAdjacentRatio':m['clarity']['lumaAdjacentAbsMean']/base if base else None,
                         'denoiseLaplacianRatio':m['denoise']['lumaLaplacianRms']/m['neutral']['lumaLaplacianRms'] if m['neutral']['lumaLaplacianRms'] else None,
                         'clarityLaplacianRatio':m['clarity']['lumaLaplacianRms']/m['neutral']['lumaLaplacianRms'] if m['neutral']['lumaLaplacianRms'] else None,
                         'historicalPixelComparison':roi.get('historicalPixelComparison')})
    write(OUT/'descriptive-metrics.json',{'interpretation':'Adjacent variation and Laplacian combine texture and noise. Reduction is not a quality pass; increase is not detail recovery. No threshold was added.', 'rows':rows})
    # Reuse the explicitly referenced registration implementation and original thresholds.
    pair_dir=ROOT/'.run/r43-canon-iso-pair-web-b6f38129-4ee6-4e8c-90be-0de925c8f4fc'
    settings=read(pair_dir/'protocol.json')['alignment']
    spec=importlib.util.spec_from_file_location('r59_old_pair',ROOT/'scripts/r43-iso-pair-crops.py')
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    import cv2
    cv2.setNumThreads(1)
    high=next(s for s in report['samples'] if s['id']=='canon-pair-6400')
    low=next(s for s in report['samples'] if s['id']=='canon-pair-100')
    images=[Image.open(ROOT/low['results']['neutral']['output'])]+[Image.open(ROOT/high['results'][v]['output']) for v in ['neutral','denoise','clarity']]
    paired=[]
    for roi in high['rois']:
        box=roi['box'];dx,dy,peak,margin,valid=module.register(images[0],images[1],box,settings)
        refbox=[box[0]+dx,box[1]+dy,box[2]+dx,box[3]+dy] if valid else box
        crops=[images[0].crop(refbox)]+[im.crop(box) for im in images[1:]]
        path=OUT/'crops'/('canon-pair-'+roi['name']+'-registered.png')
        sheet(path,crops,['ISO100 / aligned' if valid else 'ISO100 / UNREGISTERED','ISO6400 / neutral','ISO6400 / denoise .35','ISO6400 / clarity .30'])
        paired.append({'roi':roi['name'],'box':box,'referenceBox':refbox,'shift':[dx,dy],'correlation':peak,
                       'peakMargin':margin,'registered':valid,'sheet':rel(path)})
        for im in crops:im.close()
    for im in images:im.close()
    write(OUT/'pair-review.json',{'registrationScript':{'path':'scripts/r43-iso-pair-crops.py','sha256':sha(ROOT/'scripts/r43-iso-pair-crops.py')},
          'settingsUnchanged':settings,'scope':'Three pre-frozen existing central-column ROIs, current neutral full exports, existing +/-8 integer registration; separate exposures are not clean truth; no paired RMSE acceptance',
          'crops':paired})
    totals={'exportCount':sum(len(s['results']) for s in report['samples'])+len(report['replay']),
            'totalTaskSeconds':sum(r['measurement']['seconds'] for s in report['samples'] for r in s['results'].values())+sum(r['result']['measurement']['seconds'] for r in report['replay']),
            'maxSampledRssBytes':max([r['measurement']['peakRssBytes'] for s in report['samples'] for r in s['results'].values()]+[r['result']['measurement']['peakRssBytes'] for r in report['replay']]),
            'zeroChecks':{s['id']:s['zeroEqualsNeutralPixels'] for s in report['samples']},
            'replayChecks':[{k:r[k] for k in ['sample','variant','pixelsEqual','pngBytesEqual','scope']} for r in report['replay']],
            'historicalR34EqualCrops':sum(all(v['equal'] for v in row['historicalPixelComparison'].values()) for row in rows if row['historicalPixelComparison']),
            'notAcceptance':'Counts describe receipts, not quality or whole-stage acceptance'}
    write(OUT/'receipt-summary.json',totals)
    print(json.dumps(totals,ensure_ascii=False,indent=2))
    print(json.dumps(rows,ensure_ascii=False,indent=2))

if __name__=='__main__':main()
