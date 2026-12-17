"""Independent output checks. No studio_worker imports. Small full-image references."""
import hashlib,json,sys
from pathlib import Path
import numpy as np
from PIL import Image


def lin(a):
    a=a.astype(np.float64)/255
    return np.where(a<=.04045,a/12.92,((a+.055)/1.055)**2.4)


def enc(a):
    a=np.clip(a,0,1)
    return np.rint(np.clip(np.where(a<=.0031308,12.92*a,1.055*a**(1/2.4)-.055),0,1)*255).astype(np.uint8)


def weights(mask,w,h):
    y,x=np.mgrid[:h,:w]
    x=(x+.5)/w;y=(y+.5)/h
    dx=mask['x2']-mask['x1'];dy=mask['y2']-mask['y1']
    radius=np.sqrt(((x-mask['x1']-dx/2)/(dx/2))**2+((y-mask['y1']-dy/2)/(dy/2))**2)
    result=np.clip((1-radius)/mask['feather'],0,1) if mask['feather'] else (radius<=1).astype(float)
    return 1-result if mask['inverted'] else result


def smooth(v,r):
    # Sliding-window means differ from worker cumulative sums and tile traversal.
    for _ in range(3):
        v=np.lib.stride_tricks.sliding_window_view(np.pad(v,((0,0),(r,r)),mode='edge'),2*r+1,axis=1).mean(axis=-1)
        v=np.lib.stride_tricks.sliding_window_view(np.pad(v,((r,r),(0,0)),mode='edge'),2*r+1,axis=0).mean(axis=-1)
    return v


def reference_local(source,layer):
    h,w=source.shape[:2];p=layer['params'];kind=layer['kind']
    a=source[...,3]/255 if source.shape[-1]==4 else np.ones((h,w))
    rgb=lin(source[...,:3]);weight=weights(layer['mask'],w,h)*p['amount']
    if kind=='LOCAL_TINT':
        target=lin(np.array([int(p['color'][i:i+2],16) for i in (1,3,5)]))
        if p['preserveLuminance']:
            lum=rgb@np.array([.2126,.7152,.0722]); tl=float(target@np.array([.2126,.7152,.0722]))
            target=np.clip(lum[...,None]*(target/max(tl,1e-12)),0,1)
    elif kind=='LOCAL_BLUR':
        r=min(64,max(1,int(p['radius']*min(w,h)+.5)))
        den=smooth(a,r);target=np.empty_like(rgb)
        for c in range(3):target[...,c]=np.divide(smooth(rgb[...,c]*a,r),den,out=rgb[...,c].copy(),where=den>1e-12)
    else:
        target=np.zeros_like(rgb);sa=np.zeros_like(a)
        # Scalar output-pixel interpolation, independent of vectorized worker ROI sampling.
        for y in range(h):
            for x in range(w):
                sx=min(w-1,max(0,x+p['sourceOffsetX']*w));sy=min(h-1,max(0,y+p['sourceOffsetY']*h))
                x0,y0=int(sx),int(sy);fx,fy=sx-x0,sy-y0
                for xx,wx in ((x0,1-fx),(min(w-1,x0+1),fx)):
                    for yy,wy in ((y0,1-fy),(min(h-1,y0+1),fy)):
                        aa=a[yy,xx]*wx*wy;sa[y,x]+=aa;target[y,x]+=rgb[yy,xx]*aa
                if sa[y,x]>1e-12:target[y,x]/=sa[y,x]
        weight*=sa
    result=source.copy();selected=(weight>0)&(a>0)
    expected=enc(rgb*(1-weight[...,None])+target*weight[...,None])
    result[selected,:3]=expected[selected]
    return result


def main(file):
    evidence=json.loads(Path(file).read_text(encoding='utf-8'));checks=[]
    for record in evidence['cases']:
        output=Path(record['path']);source=Image.open(record['source']);actual=Image.open(output)
        assert hashlib.sha256(output.read_bytes()).hexdigest()==record['artifact']['sha256']
        assert actual.info.get('icc_profile'),record['name']+' ICC'
        assert actual.size==(record['artifact']['width'],record['artifact']['height'])
        r=record['recipe'];f=r['framing'];crop=f['crop'];w,h=source.size
        # crop_box uses floor origin, ceil end, at least one pixel.
        import math
        x0=min(w-1,max(0,math.floor(crop['x']*w)));y0=min(h-1,max(0,math.floor(crop['y']*h)))
        x1=min(w,max(x0+1,math.ceil((crop['x']+crop['width'])*w)));y1=min(h,max(y0+1,math.ceil((crop['y']+crop['height'])*h)))
        dims=(x1-x0,y1-y0)
        if f['rotateQuarterTurns']%2:dims=dims[::-1]
        if record['artifact']['role']=='EXPORT': assert actual.size==dims,(record['name'],actual.size,dims)
        result={'name':record['name'],'dimensions':actual.size,'icc':True,'hash':True}
        original=np.asarray(source);a=np.asarray(actual)
        if record['name'].startswith('r6-noop-'):
            assert np.array_equal(a,original),record['name'];result['exactIdentity']=True
        elif a.shape==original.shape:
            changed=int(np.any(a!=original,axis=-1).sum());assert changed>0,record['name'];result['changedPixels']=changed
        if record['name'] in ('r6-tint','r6-blur','r6-heal'):
            layer=r['localAdjustments'][0];ref=reference_local(original,layer)
            error=np.abs(a.astype(int)-ref.astype(int));assert error.max()<=1,(record['name'],int(error.max()))
            assert np.array_equal(a[...,3],original[...,3]);outside=weights(layer['mask'],w,h)==0
            assert np.array_equal(a[outside],original[outside]);transparent=original[...,3]==0
            assert np.array_equal(a[transparent],original[transparent]);result.update(independentMaxChannelError=int(error.max()),alphaExact=True,outsideExact=True,hiddenRgbExact=True)
        if record['name']=='r6-detail':
            assert np.array_equal(a[...,3],original[...,3]);assert np.array_equal(a[original[...,3]==0],original[original[...,3]==0]);result['alphaExact']=True
        checks.append(result)
    frozen={r['name']:r for r in evidence['cases']}
    if 'r6-frozen' in frozen:
        first=Image.open(frozen['r6-frozen']['path']); second=Image.open(frozen['r6-frozen-reference']['path'])
        assert first.mode==second.mode and first.size==second.size
        assert np.array_equal(np.asarray(first),np.asarray(second)), 'Frozen revision output pixels changed'
        # LittleCMS embeds ICC creation time at bytes 24..35 in each process.
        icc1,icc2=first.info['icc_profile'],second.info['icc_profile']
        assert len(icc1)==len(icc2) and icc1[:24]+icc1[36:]==icc2[:24]+icc2[36:], 'Frozen revision color profile changed'
        checks.append({'name':'frozen-repeat-equality','pixelsExact':True,'iccExceptCreationTimeExact':True})
    report={'status':'passed','cases':checks,'scope':'Independent local math references; structural/hash/ICC/change/noop checks for overlays, UI and combinations. No claim of full perceptual quality.'}
    Path(file).with_name('creative-pixel-validation.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(report))

if __name__=='__main__':main(sys.argv[1])
