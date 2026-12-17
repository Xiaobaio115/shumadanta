"""Independent float64 R4 export oracle. Does not import application/worker code."""
from pathlib import Path
import hashlib, io, json, math, sys
import numpy as np
from PIL import Image, ImageCms, ImageOps


def linear(v):
    return np.where(v <= .04045, v/12.92, ((v+.055)/1.055)**2.4)


def encoded(v):
    v=np.clip(v,0,1)
    return np.where(v <= .0031308,v*12.92,1.055*v**(1/2.4)-.055)


def color(rgb,p):
    v=linear(rgb/255)*2**p['exposureEv']
    t,u=p['temperatureOffset'],p['tint']
    v*=np.array([2**(.5*t+.25*u),2**(-.25*u),2**(-.5*t+.25*u)])
    lum=np.clip(np.sum(v*np.array([.2126,.7152,.0722]),axis=2),0,1)
    v*=np.exp2(p['shadows']*(1-lum)**2+p['highlights']*lum**2)[...,None]
    lum=np.sum(v*np.array([.2126,.7152,.0722]),axis=2)[...,None]
    v=lum+(v-lum)*(1+p['saturation'])
    return np.rint(np.clip((encoded(v)-.5)*2**p['contrast']+.5,0,1)*255)


def mask_weight(mask,w,h):
    yy,xx=np.mgrid[0:h,0:w]; xx=xx.astype(float)+.5; yy=yy.astype(float)+.5
    if mask['kind']=='BRUSH':
        weight=np.zeros((h,w))
        for stroke in mask['strokes']:
            points=np.asarray(stroke['points'],dtype=float)*np.array([w,h])
            distance=np.full((h,w),np.inf)
            for k in range(max(1,len(points)-1)):
                a=points[k]; b=points[min(k+1,len(points)-1)]; d=b-a
                denominator=float(d@d)
                t=np.clip(((xx-a[0])*d[0]+(yy-a[1])*d[1])/denominator,0,1) if denominator else 0
                distance=np.minimum(distance,np.hypot(xx-a[0]-t*d[0],yy-a[1]-t*d[1]))
            radius=stroke['radius']*min(w,h); hard=stroke['hardness']
            a=((distance<=radius).astype(float) if hard==1 else np.clip((1-distance/radius)/(1-hard),0,1))*stroke['opacity']
            weight=weight+(1-weight)*a if stroke['mode']=='ADD' else weight*(1-a)
    else:
        x,y=xx/w,yy/h; dx,dy=mask['x2']-mask['x1'],mask['y2']-mask['y1']; f=mask['feather']
        if mask['kind']=='RADIAL':
            d=np.hypot((x-mask['x1']-dx/2)/(dx/2),(y-mask['y1']-dy/2)/(dy/2))
            weight=np.clip((1-d)/f,0,1) if f else (d<=1).astype(float)
        else:
            t=((x-mask['x1'])*dx+(y-mask['y1'])*dy)/(dx*dx+dy*dy)
            weight=np.clip((.5+f/2-t)/f,0,1) if f else (t<=.5).astype(float)
    return 1-weight if mask['inverted'] else weight


def box_sum_naive(value, radius):
    # Deliberately different from production summed-area/tiled implementation.
    # Whole-image finite support, cropped at real boundaries.
    h,w=value.shape
    output=np.zeros_like(value,dtype=np.float64)
    for dy in range(-radius,radius+1):
        y0,y1=max(0,-dy),min(h,h-dy)
        for dx in range(-radius,radius+1):
            x0,x1=max(0,-dx),min(w,w-dx)
            output[y0:y1,x0:x1]+=value[y0+dy:y1+dy,x0+dx:x1+dx]
    return output


def retouch(rgb, alpha, params, weight):
    h,w=rgb.shape[:2]
    r=min(64,max(1,math.floor(params['radius']*min(w,h)+.5)))
    eps=(.005+.095*(1-params['detailProtection']))**2
    denom=box_sum_naive(alpha,r)
    safe=np.where(denom>0,denom,1)
    image=linear(rgb/255)
    result=np.empty_like(image)
    for c in range(3):
        channel=image[...,c]
        mean=box_sum_naive(alpha*channel,r)/safe
        variance=np.maximum(0,box_sum_naive(alpha*channel*channel,r)/safe-mean*mean)
        a=variance/(variance+eps)
        b=mean*(1-a)
        q=np.clip(box_sum_naive(alpha*a,r)/safe*channel+box_sum_naive(alpha*b,r)/safe,0,1)
        q=np.where(denom>0,q,channel)
        t=weight*params['amount']
        result[...,c]=channel*(1-t)+q*t
    output=np.rint(encoded(result)*255)
    unchanged=(alpha==0)|(weight==0)
    output[unchanged]=rgb[unchanged]
    return output


def render(source,recipe):
    with Image.open(source) as original:
        original=ImageOps.exif_transpose(original)
        rgba=np.asarray(original.convert('RGBA'),dtype=float); rgb=rgba[...,:3]
        if original.info.get('icc_profile'):
            converted=ImageCms.profileToProfile(original.convert('RGB'),ImageCms.ImageCmsProfile(io.BytesIO(original.info['icc_profile'])),ImageCms.createProfile('sRGB'),outputMode='RGB')
            rgb=np.asarray(converted,dtype=float)
    for n in recipe['colorNodes']:
        if n['enabled'] and any(n['params'].values()): rgb=color(rgb,n['params'])
    h,w=rgb.shape[:2]; current=linear(rgb/255)
    for layer in recipe['localAdjustments']:
        if not layer['enabled']: continue
        if layer['kind']=='LOCAL_RETOUCH':
            if layer['params']['amount']==0: continue
            weight=mask_weight(layer['mask'],w,h)
            if not np.any(weight): continue
            rgb=np.rint(encoded(current)*255)
            current=linear(retouch(rgb,rgba[...,3]/255,layer['params'],weight)/255)
        elif layer['kind']=='LOCAL_EXPOSURE':
            if layer['exposureEv']==0: continue
            weight=mask_weight(layer['mask'],w,h)
            current=np.clip(current*(1+weight[...,None]*(2**layer['exposureEv']-1)),0,1)
        else:
            if not any(layer['params'].values()): continue
            weight=mask_weight(layer['mask'],w,h)
            target=linear(color(np.rint(encoded(current)*255),layer['params'])/255)
            current=current*(1-weight[...,None])+target*weight[...,None]
    rgb=np.rint(encoded(current)*255)
    bg=recipe['background']; alpha=rgba[...,3]/255
    if bg['mode']!='KEEP':
        mask=next(l['mask'] for l in recipe['localAdjustments'] if l['id']==bg['foregroundMaskId'])
        alpha*=mask_weight(mask,w,h)
    if bg['mode']=='SOLID':
        background=np.array([int(bg['color'][i:i+2],16) for i in (1,3,5)])/255
        rgb=np.rint(encoded(linear(rgb/255)*alpha[...,None]+linear(background)*(1-alpha[...,None]))*255)
        result=Image.fromarray(rgb.astype('uint8'),'RGB')
    elif bg['mode']=='TRANSPARENT' or np.any(rgba[...,3]!=255):
        result=Image.fromarray(np.dstack([rgb,np.rint(alpha*255)]).astype('uint8'),'RGBA')
    else: result=Image.fromarray(rgb.astype('uint8'),'RGB')
    f=recipe['framing']; c=f['crop']; left=min(w-1,math.floor(c['x']*w)); top=min(h-1,math.floor(c['y']*h))
    result=result.crop((left,top,min(w,max(left+1,math.ceil((c['x']+c['width'])*w))),min(h,max(top+1,math.ceil((c['y']+c['height'])*h)))))
    if f['rotateQuarterTurns']: result=result.rotate(-90*f['rotateQuarterTurns'],expand=True)
    if f['flipX']: result=ImageOps.mirror(result)
    if f['flipY']: result=ImageOps.flip(result)
    return result


def main():
    manifest=json.loads(Path(sys.argv[1]).read_text(encoding='utf-8')); results=[]
    for item in manifest['cases']:
        expected=render(item['source'],item['recipe']); artifact=item['artifact']; payload=Path(item['path']).read_bytes()
        assert hashlib.sha256(payload).hexdigest()==artifact['sha256']
        with Image.open(io.BytesIO(payload)) as actual:
            fmt=item.get('format','PNG'); assert actual.format==fmt
            assert actual.size==expected.size==(artifact['width'],artifact['height'])
            assert 'srgb' in ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(io.BytesIO(actual.info['icc_profile']))).lower()
            if fmt=='JPEG':
                if expected.mode=='RGBA':
                    white=Image.new('RGB',expected.size,'white'); white.paste(expected,mask=expected.getchannel('A')); expected=white
                output=io.BytesIO(); expected.convert('RGB').save(output,format='JPEG',quality=95,subsampling=0); output.seek(0); expected=Image.open(output).convert('RGB')
            mode='RGBA' if expected.mode=='RGBA' else 'RGB'
            delta=np.abs(np.asarray(actual.convert(mode),dtype=float)-np.asarray(expected,dtype=float))
            if item['name'].startswith('r4-noop-'):
                assert delta.max()==0,(item['name'],'no-op not exact')
            tolerance=8 if fmt=='JPEG' else 1
            assert delta.max()<=tolerance,(item['name'],delta.max(),delta.mean())
            assert delta.mean()<.3,(item['name'],'mean',delta.mean())
            record={'name':item['name'],'sha256':artifact['sha256'],'format':fmt,'size':actual.size,'mode':actual.mode,'maxChannelError':float(delta.max()),'meanChannelError':float(delta.mean())}
            if fmt=='PNG' and actual.mode=='RGBA' and item['recipe']['background']['mode']=='KEEP':
                assert np.array_equal(np.asarray(actual.getchannel('A')),np.asarray(expected.getchannel('A'))),(item['name'],'alpha must be byte-exact')
                record['alphaByteExact']=True
            if item['name']=='r4-alpha-brush':
                with Image.open(item['source']) as original:
                    original_pixels=np.asarray(ImageOps.exif_transpose(original).convert('RGBA'))
                actual_pixels=np.asarray(actual.convert('RGBA'))
                h,w=original_pixels.shape[:2]
                weights=mask_weight(item['recipe']['localAdjustments'][0]['mask'],w,h)
                untouched=(original_pixels[...,3]==0)|(weights==0)
                assert np.array_equal(actual_pixels[untouched],original_pixels[untouched]),'Transparent or unselected pixels must be byte-exact'
                changed=int(np.any(actual_pixels[...,:3]!=original_pixels[...,:3],axis=2).sum())
                assert changed>0,'Retouch must change covered nontransparent texture'
                record.update(unaffectedPixelsByteExact=True,changedPixels=changed)

            if actual.mode=='RGBA':
                a=np.asarray(actual.getchannel('A')); record.update(alphaMin=int(a.min()),alphaMax=int(a.max()),softAlphaPixels=int(((a>0)&(a<255)).sum()))
            results.append(record)
    print(json.dumps({'status':'passed','scope':'independent float64 pixel oracle, no worker imports','cases':results},ensure_ascii=True))

if __name__=='__main__': main()
