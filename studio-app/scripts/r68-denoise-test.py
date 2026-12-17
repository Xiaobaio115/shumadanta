"""Compare R68 against freshly run R67, including negative controls and tiled renders."""
import os
os.environ['OPENBLAS_NUM_THREADS']='1'
import ast, hashlib, json, runpy, sys
from pathlib import Path
from time import perf_counter as now
import numpy as np
from PIL import Image, ImageDraw, PngImagePlugin
from r68_denoise import denoise,Preview

S=Path(__file__).resolve().parent
ROOT=S.parent
V=ROOT/'verification'
OUT=V/'r68-denoise'
OLD=V/'r67-denoise/results.json'
PROTO=V/'r61-denoise/protocol.json'
archive=json.loads(OLD.read_text('utf8'))
alg=runpy.run_path(str(S/'r67-denoise-cpu.py'))
r67,cv2=alg['denoise'],alg['cv2']
cv2.setNumThreads(1)
cv2.ocl.setUseOpenCL(False)


def helper(path,name):
    # Extract only the frozen pure chart and score functions. Avoid runner side effects.
    tree=ast.parse(path.read_text('utf-8-sig'))
    tree.body=[f for f in tree.body if isinstance(f,ast.FunctionDef) and f.name==name]
    scope=dict(np=np,cv2=cv2)
    exec(compile(tree,str(path),'exec'),scope)
    return scope[name]


def sha(p):
    with p.open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()


def errors(a,b):
    d=np.abs(a.astype(np.int16)-b)
    return dict(pixels=a.shape[0]*a.shape[1],changed=int(np.count_nonzero(d.max(axis=2))),
                maxAbs=int(d.max()),rmse=float(np.sqrt(np.mean(d.astype(float)**2))))


def compare(a,origin=(0,0),amount=.35):
    start=now()
    ref=r67(a,amount,origin=origin)
    before=now()-start
    start=now()
    z=denoise(a,amount,origin=origin,workers=1,tile=512)
    after=now()-start
    delta=z[:,:,:3].astype(int)-a[:,:,:3]
    assert np.all(delta==delta[...,:1])
    row=dict(r67Seconds=before,singleSeconds=after,r67Diff=errors(ref,z),tiles=[])
    for step,shift in [(128,(0,0)),(113,(37,53))]:
        tile=denoise(a,amount,origin=origin,workers=4,tile=step,offset=shift)
        assert np.array_equal(z,tile),errors(z,tile)
        row['tiles'].append(dict(size=step,offsetYX=shift,**errors(z,tile)))
    return z,ref,row


def photos(samples):
    rows=[]
    for sample in samples.values():
        with Image.open(ROOT/sample['neutral']) as im:
            for name,box in sample['crops'].items():
                x,y,r,b=box
                l,t=max(0,x-11),max(0,y-11)
                a=np.asarray(im.crop((l,t,min(im.width,r+11),min(im.height,b+11))))
                core=np.s_[y-t:b-t,x-l:r-l]
                z,ref,row=compare(a,(t,l))
                item=sample['id']+'/'+name
                old=next(p for p in archive['photos'] if p['id']==item)
                assert old['box']==box
                with Image.open(OLD.parent/old['sheet']) as sheet:
                    start=b-y+48
                    assert np.array_equal(ref[core],np.asarray(sheet.crop((0,start,r-x,start+b-y))))
                row.update(id=item,box=box,core=errors(z[core],ref[core]),
                           coreSha256=hashlib.sha256(z[core].tobytes()).hexdigest())
                rows.append(row)
    assert len(rows)==17
    return rows


def seams(samples):
    credit='USDA / Bob Nichols (public domain). Canon: Nis Donatzsky, CC BY-SA 4.0. Cropped, filtered, differences. CC BY-SA 4.0.'
    canvas=Image.new('RGB',(1036,4*218+22),'#20242a')
    draw=ImageDraw.Draw(canvas)
    rows=[]
    for k,(name,x,y) in enumerate([('Skin',3840,1536),('Fabric',3072,3328),('Dark hair',3328,1536),('Shadow',2816,1792)]):
        sample=samples['singer' if k<3 else 'canon-pair-6400']
        with Image.open(ROOT/sample['neutral']) as im:
            a=np.asarray(im.crop((x-256,y-256,x+256,y+256)))
        origin=(y-256,x-256)
        ref=r67(a,origin=origin)
        whole=denoise(a,tile=512,workers=1,origin=origin)
        grid=denoise(a,tile=256,origin=origin)
        shifted=denoise(a,tile=192,offset=(37,53),origin=origin)
        assert np.array_equal(whole,grid) and np.array_equal(whole,shifted)
        bare=np.empty_like(a)
        for i in (0,256):
            for j in (0,256):
                box=np.s_[i:i+256,j:j+256]
                bare[box]=denoise(a[box],origin=(origin[0]+i,origin[1]+j),workers=1,tile=256)
        core=np.s_[128:384,128:384]
        yy,xx=np.indices((256,256))
        band=(abs(xx-127.5)<11)|(abs(yy-127.5)<11)
        def banderr(z):
            return errors(whole[core][band,None,:],z[core][band,None,:])
        rows.append(dict(name=name,xy=[x,y],r67=errors(ref[core],whole[core]),grid=banderr(grid),
                         shifted=errors(whole,shifted),noHalo=banderr(bare)))
        assert rows[-1]['noHalo']['changed']>0
        def diff(z):return np.clip(128+24*(z.astype(int)-whole),0,255).astype('uint8')
        for col,(label,z) in enumerate(zip((name+' / input','R67','R68','24x tiled - whole','24x no halo - whole'),(a,ref,grid,diff(grid),diff(bare)))):
            draw.text((208*col+3,218*k+2),label,fill='white')
            canvas.paste(Image.fromarray(z[158:354,154:358]),(208*col,218*k+19))
    draw.text((4,canvas.height-20),credit,fill='white')
    info=PngImagePlugin.PngInfo()
    info.add_text('Description',credit+' https://creativecommons.org/licenses/by-sa/4.0/')
    canvas.save(OUT/'seams.png',pnginfo=info)
    return rows


def synth():
    chart=helper(S/'r63-denoise-test.py','chart')
    score=helper(S/'r67-denoise-test.py','score')
    clean,regions=chart()
    data={}
    for case,frozen in archive['synthetic'].items():
        trials=[]
        for seed,prior in enumerate(frozen['trials']):
            rng=np.random.default_rng(6300+seed)
            noise=rng.standard_normal(clean.shape)
            if case=='correlated6':
                noise=cv2.GaussianBlur(noise,(5,5),.85)
                noise=6*noise/noise.std()
            elif case=='impulse':noise=(rng.random(clean.shape)<.02)*np.sign(noise)*40
            else:noise*={'clean':0,'white3':3,'white10':10}[case]
            a=np.repeat(np.rint(clean+noise).clip(0,255).astype('uint8')[...,None],3,axis=2)
            z,ref,row=compare(a)
            metrics={}
            for key,sl in regions.items():
                truth=clean[sl].astype(float)
                assert score(ref[sl][...,0].astype(float),truth,key)==prior[key]['r67']
                metrics[key]=score(z[sl][...,0].astype(float),truth,key)
            wins=all(metrics[key][metric]<prior[key]['legacy'][metric] for key,metric in
                     [('flat','rmse'),('curved','rmse'),('curved','markRmse')])
            trials.append(dict(seed=6300+seed,metrics=metrics,beatsLegacy=bool(wins),**row))
        means={k:{m:float(np.mean([t['metrics'][k][m] for t in trials])) for m in metrics[k]} for k in regions}
        data[case]=dict(trials=trials,mean=means,wins=sum(t['beatsLegacy'] for t in trials),
                        r67={k:frozen['mean'][k]['r67'] for k in regions})
        print(case,means['flat'],data[case]['wins'],flush=True)
    return data


def angles():
    out=[]
    x=np.arange(16,241)
    for case in archive['angles']:
        angle=case['degrees']
        y=128+np.rint((x-128)*np.tan(np.deg2rad(angle))).astype(int)
        a=np.full((257,257,3),128,np.uint8)
        a[y,x]=160
        for p in case['r67']:
            z=denoise(a,origin=tuple(p['origin']))[...,0].astype(float)
            vals=z[y[12:-12],x[12:-12]]
            gain=float((vals.mean()-128)/32)
            rms=float(np.sqrt(np.mean((vals-160)**2)))
            changed=int(np.sum(z!=a[...,0]))
            out.append(dict(degrees=angle,origin=p['origin'],gain=gain,rmse=rms,changed=changed,
                            matched=(gain,rms,changed)==(p['centerGain'],p['centerRMSE'],p['changedPixels'])))
    return out


def extra():
    rng=np.random.default_rng(68)
    rows=[]
    a=rng.integers(119,137,(151,173,4),dtype='uint8')
    a[::13,::13,:3]=255
    a[4::13,4::13,:3]=0
    a[:,:,3]=255
    a[40,48,3]=128
    a[101,111,3]=0
    for src in (a,a[:,:,:3],a[:1,:1],a[:1],a[:,:1],a[::-1,::-1,:3],a[:2,:17],a[:5,:3],a[:9,:6],a[:11,:8]):
        snap=src.copy()
        cache=Preview(src,origin=(4,5))
        for amount in (0,.01,.35,.49,.5,.51,.85,1):
            z,ref,row=compare(src,(4,5),amount)
            assert np.array_equal(z,cache.render(amount))
            if not amount:assert np.array_equal(z,src)
            if src.shape[2]==4:
                assert np.array_equal(z[:,:,3],src[:,:,3])
                for y,x in zip(*np.where(src[:,:,3]!=255)):
                    sl=np.s_[max(0,y-11):y+12,max(0,x-11):x+12]
                    assert np.array_equal(z[sl],src[sl])
            rows.append(dict(amount=amount,shape=src.shape,**row))
        assert np.array_equal(src,snap)
    hidden=a.copy()
    hidden[hidden[:,:,3]!=255,:3]=0
    opaque=a[:,:,3]==255
    assert np.array_equal(denoise(hidden)[opaque],denoise(a)[opaque])
    return rows


def main():
    start=now()
    samples={s['id']:s for s in json.loads(PROTO.read_text('utf-8-sig'))['samples']}
    files=[S/n for n in ['r63-denoise-test.py','r65-denoise-cpu.py','r67-denoise-cpu.py','r67-denoise-test.py',
                          'r68_denoise.c','r68_denoise.py','r68-denoise-test.py']]+[OLD,PROTO,OUT/'r68.dll']
    files+=[ROOT/s['neutral'] for s in samples.values()]
    hashes={p.relative_to(ROOT).as_posix():sha(p) for p in files}
    for s in samples.values():assert hashes[Path(s['neutral']).as_posix()]==s['neutralSha256']
    data=dict(sha256=hashes,amount=.35,qualityAccepted=False,productionIntegrated=False,
              photos=photos(samples),seams=seams(samples),synthetic=synth(),angles=angles(),extra=extra())
    for row in data['photos']+data['extra']+[t for case in data['synthetic'].values() for t in case['trials']]:
        assert row['r67Diff']['changed']==0, row
    assert all(p['matched'] for p in data['angles'])
    assert all(sha(ROOT/k)==v for k,v in hashes.items())
    data['seconds']=now()-start
    (OUT/'results.json').write_text(json.dumps(data,allow_nan=False,indent=2)+'\n',encoding='utf8')
    print('finished',data['seconds'])

if __name__=='__main__':main()
