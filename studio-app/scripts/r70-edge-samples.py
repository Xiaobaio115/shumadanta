"""Two manually sampled patches, a local brush and an uncertainty-aware alpha estimate."""
import sys, json, runpy, hashlib, time
from pathlib import Path
sys.dont_write_bytecode=True
import numpy as np
import cv2
from PIL import Image, ImageDraw, PngImagePlugin
cv2.setNumThreads(1)
cv2.ocl.setUseOpenCL(False)
S=Path(__file__).resolve(); ROOT=S.parents[1]; OUT=ROOT/'verification/r70-edge'
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
read=lambda p:json.loads(p.read_bytes())
byte=lambda x:np.clip(np.rint(x),0,255).astype('uint8')


def solve(rgb,alpha,brush,fg,bg):
    """XYXY sample boxes. Return direct inversion, protected result and diagnostics. No RGB writes."""
    if alpha.ndim!=2 or rgb.shape!=(*alpha.shape,3) or brush.shape!=alpha.shape or any(a.dtype!=np.uint8 for a in (rgb,alpha,brush)):
        raise ValueError('Expected matching RGB8 and two byte planes')
    def sample(box):
        l,t,r,b=box
        if not (0<=l<r<=alpha.shape[1] and 0<=t<b<=alpha.shape[0] and (r-l)*(b-t)>=9):raise ValueError('sample bounds')
        a=rgb[t:b,l:r].reshape(-1,3).astype(float)
        m=np.median(a,0)
        return m,1.4826*np.median(abs(a-m),0)
    f,sf=sample(fg); b,sb=sample(bg)
    noise=np.maximum(1.,np.maximum(sf,sb))
    axis=(f-b)/noise
    snr=float(np.linalg.norm(axis))
    report=dict(fg=fg,bg=bg,F=f.tolist(),B=b.tolist(),noise=noise.tolist(),snr=snr)
    raw=alpha.copy(); out=alpha.copy(); use=brush>0
    if snr<1e-8 or not use.any():return raw,out,report
    z=(rgb[use].astype(float)-b)/noise
    estimate=np.clip(np.sum(z*axis,1)/snr**2,0,1)
    residual=np.linalg.norm(z-estimate[:,None]*axis,axis=1)
    prior=alpha[use]/255.; strength=brush[use]/255.
    raw[use]=byte(255*(prior+strength*(estimate-prior)))
    # Retain the current value inside an uncertainty interval. Abstain for unreliable pairs.
    delta=estimate-prior
    change=np.sign(delta)*np.maximum(0,abs(delta)-1.5/snr)
    trust=np.clip((snr-5)/7,0,1)*np.clip((6-residual)/3,0,1)
    out[use]=byte(255*(prior+strength*trust*change))
    assert np.array_equal(out[~use],alpha[~use])
    report.update(selected=int(use.sum()),directChanges=int((raw!=alpha).sum()),changes=int((out!=alpha).sum()),rejected=int((trust==0).sum()))
    return raw,out,report


def sheet(name,heads,rows,credit=''):
    h,w=rows[0][0].shape[:2]; canvas=Image.new('RGB',((w+4)*len(heads),28+(h+4)*len(rows)+24),'#18202a');d=ImageDraw.Draw(canvas)
    for i,label in enumerate(heads):d.text((i*(w+4)+3,6),label,fill='white')
    for j,row in enumerate(rows):
        for i,a in enumerate(row):canvas.paste(Image.fromarray(a).convert('RGB'),(i*(w+4),28+j*(h+4)))
    d.text((4,canvas.height-20),credit,fill='white');meta=PngImagePlugin.PngInfo();meta.add_text('Description',credit)
    canvas.save(OUT/name,pnginfo=meta)


def synthetic(test,history):
    rows=[];results={}; cases=[]
    def capture(rgb,a,sel,truth,band,region=None):
        cases.append((rgb,a,truth,band,region))
        return {k:dict(interferenceMean=0,interferenceAbove26=0) for k in ('input','r64','r67')},[rgb,truth,a,a,a]
    gen=test['stress'];gen.__globals__.update(evaluate=capture,tile_test=lambda *a,**kw:[],sheet=lambda *a:None);gen()
    def check(name,rgb,a,truth,band,region,fg,bg,sl,arch=None):
        brush=band.astype('uint8')*255
        base=test['refine'](rgb,a,np.full_like(a,255))
        direct,out,info=solve(rgb,a,brush,fg,bg)
        assert np.array_equal(out,solve(rgb,a,brush,fg,bg)[1])
        info['metrics']={}
        for k,v in zip(['input','r67','direct','guard'],[a,base,direct,out]):
            e=abs(v/255.-truth);blank=band&(truth==0);soft=band&(truth>.05)&(truth<.95)
            m=dict(mae=float(e[band].mean()),bgMean=float(v[blank].mean()/255),bgAbove26=int((v[blank]>26).sum()),softMae=float(e[soft].mean()))
            if region is not None:m['lineMean']=float(v[region].mean()/255)
            info['metrics'][k]=m
            if arch and k in ('input','r67'):assert abs(m['mae']-arch[k]['mae'])<1e-7
        results[name]=info
        rows.append([cv2.resize(v[sl],(224,72),interpolation=cv2.INTER_NEAREST) for v in (rgb,byte(truth*255),a,base,direct,out)])
    for case,arch in zip(cases,history['stress'],strict=True):
        check(arch['name'],*case,(60,114,110,121),(60,80,110,87),np.s_[86:122,8:120],arch)
    y,x=np.indices((96,224)); bg=np.array([164,122,85]);fg=np.array([246,244,234])
    # Two reference chips outside the test strip. Only the brush strip counts in metrics.
    for name in ['clear','partialSample','refracted','sameColor']:
        truth=np.where((y>=27)&(y<67),.13+.18*(x/223)+.58*np.exp(-((y-41-6*np.sin(x/24))/2)**2),0.)
        truth[80:90]=.55 if name=='partialSample' else 1.
        f=bg if name=='sameColor' else fg
        scene=bg+(f-bg)*truth[...,None]
        if name=='refracted':scene+=((truth>0)&(y<67))[...,None]*(f-bg)*(.27*np.sin(x/17))[...,None]
        rgb=byte(scene+np.random.default_rng(7040).normal(0,1.5,scene.shape))
        a=byte(255*np.where((y>=30)&(y<64),.21,0))
        check(name,rgb,a,truth,(y>=18)&(y<78),None,(30,81,90,89),(30,4,90,12),np.s_[12:84,:])
    sheet('truth.png',['RGB','Truth','Input','R67 auto','Direct','Guard'],rows,'R67 stress 1-8  /  clear, partial sample, refracted, same color')
    return results


def photo(name,rgb,a,brush,fg,bg,sl,base,credit,test,scale):
    direct,out,info=solve(rgb,a,brush,fg,bg)
    assert np.array_equal(a,solve(rgb,a,brush*0,fg,bg)[1]) and np.array_equal(a,solve(rgb,a,brush,fg,fg)[1])
    paint=rgb.copy()
    for box,color in ((fg,(60,255,153)),(bg,(242,120,24))):cv2.rectangle(paint,box[:2],(box[2]-1,box[3]-1),color,1)
    def zoom(v):return cv2.resize(v[sl],None,fx=scale,fy=scale,interpolation=cv2.INTER_NEAREST)
    def render(v,level):
        t=v[sl][...,None]/255.; lin=test['srgb_to_linear'](rgb[sl].astype('float32')/255)
        return cv2.resize(byte(test['linear_to_srgb'](lin*t+(1-t)*level)*255),None,fx=scale,fy=scale,interpolation=cv2.INTER_NEAREST)
    planes=[a,base,direct,out] if base is not None else [a,direct,out]
    rows=[[zoom(paint)]+[zoom(v) for v in planes]]+[[zoom(rgb)]+[render(v,k) for v in planes] for k in (1.,0.)]
    sheet(name+'.png',['F green / B orange','Input']+(['R67 guide'] if base is not None else [])+['Direct','Guard'],rows,credit)
    info['outside']=int(((a!=out)&(brush==0)).sum()); info['alphaStats']={}
    for k,v in [('input',a),('direct',direct),('guard',out)]:
        u=v[brush>0];info['alphaStats'][k]=dict(mean=float(u.mean()),partial=int(((u>0)&(u<255)).sum()),above26=int((u>26).sum()),above230=int((u>230).sum()),maxChange=int(abs(v.astype(int)-a).max()))
    return info,out


def main():
    start=time.perf_counter(); OUT.mkdir(exist_ok=True)
    hist=read(ROOT/'verification/r67-hair/results.json'); guide=read(ROOT/'verification/r67-hair/guide.json')
    hashes={**hist['sha256'],**guide['inputs']}
    glass=read(ROOT/'verification/r66-glass/results.json'); hashes[glass['webReport']]=glass['webReportSHA256'];hashes[glass['source']['file']]=glass['source']['sha256']
    export=read(ROOT/glass['webReport'])['checks'][1]['result']['beforeExport'];hashes[export['file']]=export['sha256']
    for p,h in hashes.items():assert sha(ROOT/p)==h,p
    test=runpy.run_path(str(S.with_name('r67-hair-test.py')));fn=runpy.run_path(str(S.with_name('r67-hair-guide.py')))['guide']
    result=dict(script=sha(S),inputs=hashes,synthetic=synthetic(test,hist),qualityAccepted=False)
    proto=read(test['PROTO']); im=np.array(Image.open(test['PHOTO']).crop(proto['cropXYXY']));rgb=im[:,:,:3];a=im[:,:,3]
    mark=np.full_like(a,128);cv2.line(mark,(392,222),(451,196),255,7);mask=np.zeros_like(a);mask[183:250,360:485]=255
    base=fn(rgb,a,mask,mark);assert int((a!=base).sum())==guide['photoChanged']
    y,x=np.indices(a.shape);brush=byte(255*np.clip((12-abs(y-222+.44*(x-392)))/4,0,1)*np.clip((45-abs(x-422))/6,0,1))
    h,z=photo('hair',rgb,a,brush,(412,221,422,228),(411,191,423,198),np.s_[183:250,360:485],base,'Cinematic Portrait in Golden Hour / pu.photograph / CC BY-SA 4.0 / cropped and composited',test,2)
    h['guideChanges']=int((a!=base).sum());h['disks']=[]
    for group,disks in proto['referenceDisks'].items():
        for cx,cy,r in disks:
            disk=(x-cx)**2+(y-cy)**2<=r*r;bg='Background' in group;val=float(np.percentile(z[disk],95 if bg else 5))
            h['disks'].append(dict(group=group,selected=int((brush[disk]>0).sum()),value=val,passed=val<=26 if bg else val>=230))
    result['hair']=h
    with Image.open(ROOT/glass['source']['file']) as src, Image.open(ROOT/export['file']) as matte:
        for name,box,fg,bg,points in [('rim',(515,238,815,358),(589,253,600,261),(532,281,545,292),[(559,251),(605,279),(664,302),(727,316),(788,321)]),('rim-bright',(515,238,815,358),(637,255,646,265),(532,281,545,292),[(559,251),(605,279),(664,302),(727,316),(788,321)]),('foot',(697,1325,997,1450),(765,1378,776,1384),(953,1400,967,1411),[(729,1412),(838,1405),(902,1396),(935,1382)])]:
            l,t,r,b=box;rgb=np.array(src.crop(box).convert('RGB'));a=np.array(matte.crop(box))[:,:,3];brush=np.zeros_like(a)
            cv2.polylines(brush,[np.array(points,np.int32)-[l,t]],False,255,17);brush=cv2.GaussianBlur(brush,(9,9),2)
            local=lambda v:[v[0]-l,v[1]-t,v[2]-l,v[3]-t]
            info,z=photo(name,rgb,a,brush,local(fg),local(bg),np.s_[:,:],None,'Bent drinking glass - 2 / Almanta / CC BY-SA 4.0 / cropped and composited',test,1)
            info.update(box=box,points=points)
            shifted=[]
            for dx,dy in ((-4,0),(4,0),(0,-4),(0,4)):
                pair=[fg[0]+dx,fg[1]+dy,fg[2]+dx,fg[3]+dy]
                _,trial,stats=solve(rgb,a,brush,local(pair),local(bg))
                err=abs(trial.astype(float)-z)[brush>0]
                shifted.append(dict(offset=[dx,dy],meanDelta=float(err.mean()),above26=int((err>26).sum()),snr=stats['snr']))
            info['sensitivity']=shifted
            result[name]=info
    result['seconds']=time.perf_counter()-start
    (OUT/'results.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf8')
    for n,v in result['synthetic'].items():print(n,round(v['snr'],2),[round(x['mae'],5) for x in v['metrics'].values()])
    for k in ['hair','rim','rim-bright','foot']:print(k,{n:x for n,x in result[k].items() if n!='disks'})
    print('disks',sum(d['passed'] for d in h['disks']),sum(d['selected'] for d in h['disks']),result['seconds'])
if __name__=='__main__':main()

