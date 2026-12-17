"""Independent float64 R3 export oracle. Does not import application/worker code."""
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
        if layer['kind']=='LOCAL_EXPOSURE':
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
            tolerance=8 if fmt=='JPEG' else 1
            assert delta.max()<=tolerance,(item['name'],delta.max(),delta.mean())
            assert delta.mean()<.3,(item['name'],'mean',delta.mean())
            record={'name':item['name'],'sha256':artifact['sha256'],'format':fmt,'size':actual.size,'mode':actual.mode,'maxChannelError':float(delta.max()),'meanChannelError':float(delta.mean())}
            if actual.mode=='RGBA':
                a=np.asarray(actual.getchannel('A')); record.update(alphaMin=int(a.min()),alphaMax=int(a.max()),softAlphaPixels=int(((a>0)&(a<255)).sum()))
            results.append(record)
    print(json.dumps({'status':'passed','scope':'independent float64 pixel oracle, no worker imports','cases':results},ensure_ascii=True))

if __name__=='__main__': main()
