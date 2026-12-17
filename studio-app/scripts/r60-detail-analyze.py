"""Fixed-ROI diagnostics for the single frozen R60 candidate; no acceptance tuning."""
import importlib.util, json, hashlib
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw
ROOT=Path(__file__).resolve().parents[1]; OUT=ROOT/'verification/r60-detail';OLD=ROOT/'verification/r59-detail'
def load(path):return json.loads(path.read_text('utf8'))
def write(path,data):path.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
import sys
sys.path.insert(0,str(OUT/'source'))
from studio_worker.creative import _box, _linear
sp=importlib.util.spec_from_file_location('candidate',OUT/'source/r60-detail-candidate.py');candidate=importlib.util.module_from_spec(sp);sp.loader.exec_module(candidate)

def diagnostics(neutral, image):
    n=np.asarray(neutral,dtype=np.float64);a=np.asarray(image,dtype=np.float64)
    y=a@np.array([.2126,.7152,.0722]); ny=n@np.array([.2126,.7152,.0722])
    coherence,_=candidate.local_fields(_linear(n))
    weight=coherence**2
    gy,gx=np.gradient(y);ngy,ngx=np.gradient(ny)
    # Ignore operator support near ROI boundaries for diagnostics only; displayed/exported ROI is unchanged.
    core=np.s_[5:-5,5:-5]
    weighted=lambda z:float(np.sum((weight*z)[core])/max(np.sum(weight[core]),1e-12))
    excursion=[]
    for c in range(3):
        windows=candidate.neighborhoods(n[...,c])
        lo,hi=windows.min(axis=(-1,-2)),windows.max(axis=(-1,-2))
        excursion.append(np.maximum(lo-a[...,c],0)+np.maximum(a[...,c]-hi,0))
    high=(y-_box(y,1))[core]
    return {'rgbMaeToNeutral':float(np.abs(a-n).mean()),
            'highPassLumaRms':float(np.sqrt(np.mean(high**2))),
            'coherentGradientError':weighted(np.sqrt((gx-ngx)**2+(gy-ngy)**2)),
            'coherentGradientMagnitude':weighted(np.sqrt(gx*gx+gy*gy)),
            'localExtremaExcursionMean':float(np.stack(excursion,axis=-1)[core].mean()),
            'localExtremaExcursionMax':float(np.stack(excursion,axis=-1)[core].max()),
            'lumaAdjacentAbsMean':float((np.abs(np.diff(y,axis=0)).mean()+np.abs(np.diff(y,axis=1)).mean())/2)}

def sheet(path, images, labels):
    w,h=images[0].size;gap=12;head=28
    result=Image.new('RGB',(3*w+2*gap,2*(h+head)+gap),'#202225');draw=ImageDraw.Draw(result)
    for i,(image,label) in enumerate(zip(images,labels)):
        col,row=i%3,i//3; x,y=col*(w+gap),row*(h+head+gap)
        result.paste(image,(x,y+head));draw.text((x+4,y+7),label,fill='white')
    result.save(path)

def main():
    p=load(OUT/'protocol.json');new=load(OUT/'report.json');old=load(OLD/'report.json')
    smooth=set(p['decisionRules']['denoiseSmoothProtection']);texture=set(p['decisionRules']['denoiseTextureProtection'])
    rows=[]
    for s in p['samples']:
        a=next(r for r in old['samples'] if r['id']==s['id']);b=next(r for r in new['samples'] if r['id']==s['id'])
        images={v:Image.open(ROOT/a['results'][v]['output']) for v in ('neutral','denoise','clarity')}
        images.update({v+'Candidate':Image.open(ROOT/b['results'][v]['output']) for v in ('denoise','clarity')})
        for name,box in s['crops'].items():
            crops={v:im.crop(box).convert('RGB') for v,im in images.items()};key=s['id']+'/'+name
            stats={v:diagnostics(crops['neutral'],im) for v,im in crops.items()}
            checks={};n,d,c,dc,cc=[stats[v] for v in ['neutral','denoise','clarity','denoiseCandidate','clarityCandidate']]
            if key in smooth:
                checks['denoiseSmoothNonRegression']=dc['highPassLumaRms']<=d['highPassLumaRms']
                checks['denoiseStillReducesNoiseProxy']=dc['highPassLumaRms']<n['highPassLumaRms']
            if key in texture:
                checks['denoiseTextureNonRegression']=dc['coherentGradientError']<=d['coherentGradientError']
                checks['clarityRetainsCoherentContrast']=cc['coherentGradientMagnitude']>=n['coherentGradientMagnitude']
            checks['clarityNoiseNonRegression']=cc['highPassLumaRms']<=c['highPassLumaRms']
            checks['clarityExtremaMeanNonRegression']=cc['localExtremaExcursionMean']<=c['localExtremaExcursionMean']
            checks['clarityExtremaMaxNonRegression']=cc['localExtremaExcursionMax']<=c['localExtremaExcursionMax']
            path=OUT/'crops'/(s['id']+'-'+name+'-compare.png')
            order=['neutral','denoise','denoiseCandidate','neutral','clarity','clarityCandidate']
            sheet(path,[crops[v] for v in order],['Neutral / 100%','Legacy denoise .35','Candidate denoise .35','Neutral / 100%','Legacy clarity .30','Candidate clarity .30'])
            for v in ('denoiseCandidate','clarityCandidate'):crops[v].save(OUT/'crops'/(s['id']+'-'+name+'-'+v+'.png'))
            row={'id':key,'box':box,'sheet':path.relative_to(ROOT).as_posix(),'sheetSha256':sha(path),'metrics':stats,'checks':checks}
            rows.append(row)
            print(key, 'failed='+','.join(k for k,v in checks.items() if not v),flush=True)
            for im in crops.values():im.close()
        for im in images.values():im.close()
    result={'analysisScriptSha256':sha(Path(__file__)),'protocolSha256':sha(OUT/'protocol.json'),
      'metricsDefinition':{'domain':'encoded sRGB code values, 0..255; luma .2126/.7152/.0722',
        'textureWeight':'continuous coherence^2 from neutral linear RGB, fixed candidate structure tensor; no selected pixels or tuned cut-off',
        'diagnosticBoundary':'discard 5 pixels around each fixed crop for metric derivatives only; no image crop change',
        'noiseProxy':'RMS(luma - radius1 box mean); includes true signal, not a physical noise estimate',
        'extremaProxy':'RGB excursions outside neutral 3x3 min/max; not complete broad halo measurement',
        'limitations':'No clean reference. These are conservative rejection diagnostics, not calibrated perceptual acceptance thresholds. Directional pass alone cannot authorize integration.'},
      'rows':rows,'failedChecks':[{'roi':r['id'],'check':k} for r in rows for k,v in r['checks'].items() if not v],
      'allProtectionDirectionsPassed':all(all(r['checks'].values()) for r in rows),'qualityAccepted':False,'productionIntegrated':False}
    write(OUT/'objective-review.json',result)
    # Reuse the R59 registration exactly; different exposures remain a visual aid, not ground truth.
    pairing=load(OLD/'pair-review.json');oldlo=next(r for r in old['samples'] if r['id']=='canon-pair-100')
    with Image.open(ROOT/oldlo['results']['neutral']['output']) as low:
        for r in pairing['crops']:
            key='canon-pair-6400-'+r['roi'];im=low.crop(r['referenceBox']).convert('RGB')
            v1=Image.open(OLD/'crops'/(key+'-denoise.png'));v2=Image.open(OUT/'crops'/(key+'-denoiseCandidate.png'))
            c1=Image.open(OLD/'crops'/(key+'-clarity.png'));c2=Image.open(OUT/'crops'/(key+'-clarityCandidate.png'))
            path=OUT/'crops'/('pair-'+r['roi']+'-registered.png')
            sheet(path,[im,v1,v2,im,c1,c2],['ISO100 registered / separate exposure','ISO6400 legacy denoise','ISO6400 candidate denoise','ISO100 registered / separate exposure','ISO6400 legacy clarity','ISO6400 candidate clarity'])
            r['candidateSheet']=path.relative_to(ROOT).as_posix();r['candidateSheetSha256']=sha(path)
            for image in [im,v1,v2,c1,c2]:image.close()
    pairing['inheritedFrom']='verification/r59-detail/pair-review.json';pairing['newRegistrationRun']=False
    write(OUT/'pair-review.json',pairing)
    print('allProtectionDirectionsPassed',result['allProtectionDirectionsPassed'])
if __name__=='__main__':main()
