"""Independent R10 downloaded PNG checks; imports only the independent R9 geometry oracle."""
from pathlib import Path
import importlib.util, json, sys, hashlib, math
import numpy as np
from PIL import Image, ImageOps, ImageDraw
spec=importlib.util.spec_from_file_location('geometry_oracle',Path(__file__).with_name('verify-protection-download.py'))
geo=importlib.util.module_from_spec(spec);spec.loader.exec_module(geo)
def verify(manifest):
    src=Path(manifest['source']);assert hashlib.sha256(src.read_bytes()).hexdigest()==manifest['sourceSha256']
    original=ImageOps.exif_transpose(Image.open(src))
    assert original.mode == 'RGB', 'This verifier accepts only opaque normalized RGB samples'
    image=original;a=np.asarray(image);h,w=a.shape[:2]
    actual_image=Image.open(manifest['output']);reference_image=Image.open(manifest['reference'])
    for im in [actual_image,reference_image]:
        assert im.format=='PNG' and im.size==image.size and im.info.get('icc_profile') and not im.getexif()
    actual=np.asarray(actual_image.convert('RGB'));reference=np.asarray(reference_image.convert('RGB'))
    recipe=manifest['recipe'];layers=recipe['localAdjustments'];l=layers[0];r=l['params']['skinRange'];assert r['enabled']
    assert recipe['source']['originalSha256']==manifest['sourceSha256']
    assert geo.identity(recipe.get('detail',geo.IDENTITY['detail']),geo.IDENTITY['detail'])
    assert not recipe.get('modelManifest')
    assert all(not layer['params'].get('skinRange',{}).get('enabled',False) for layer in layers[1:]), 'Only the first layer may use a sampled range in this verifier'
    assert all(layer['kind']=='LOCAL_RETOUCH' and layer['mask']['kind']=='PROTECTED_RADIAL' for layer in layers)
    assert all(all(float(v)==0 for v in node['params'].values()) for node in recipe['colorNodes'])
    assert recipe['background']['mode']=='KEEP' and not recipe.get('overlays')
    assert recipe['geometry']=={'targets':[],'manualControlPoints':[]}
    assert recipe['framing']=={'rotateQuarterTurns':0,'flipX':False,'flipY':False,'crop':{'x':0.0,'y':0.0,'width':1.0,'height':1.0}}
    rgb=a.astype(np.float64)/255
    luminance=rgb[...,0]*.299+rgb[...,1]*.587+rgb[...,2]*.114
    chroma=np.stack([.564*(rgb[...,2]-luminance),.713*(rgb[...,0]-luminance)],axis=-1)
    x=min(w-1,math.floor(r['sampleX']*w));y=min(h-1,math.floor(r['sampleY']*h));radius=min(16,max(1,math.floor(.005*min(w,h)+.5)))
    sample=chroma[max(0,y-radius):min(h,y+radius+1),max(0,x-radius):min(w,x+radius+1)].mean(axis=(0,1))
    distance=np.sqrt(np.sum((chroma-sample)**2,axis=2))
    geometry=[geo.mask_math(layer['mask'],w,h) for layer in layers]
    other=np.zeros((h,w),dtype=bool)
    for layer,g in zip(layers[1:],geometry[1:]):
        if layer['enabled'] and layer['params']['amount']>0: other|=g['support']
    excluded=(geometry[0]['protected']>0)&(distance>r['tolerance']+1e-8)&~other
    outside=np.ones((h,w),dtype=bool)
    for layer,g in zip(layers,geometry):
        if layer['enabled'] and layer['params']['amount']>0: outside&=~g['support']
    stats={'excludedColor':geo.delta_stats(actual,a,excluded),'excludedWithoutConstraint':geo.delta_stats(reference,a,excluded),'outsideMask':geo.delta_stats(actual,a,outside),'constraintVsDisabled':geo.delta_stats(actual,reference),'sourceVsResult':geo.delta_stats(actual,a),'sampleChroma':sample.tolist(),'samplePixel':[x,y],'size':[w,h]}
    assert stats['excludedColor']['pixels']>0
    assert stats['excludedColor']['changedPixels']==0
    assert stats['outsideMask']['changedPixels']==0
    assert stats['constraintVsDisabled']['changedPixels']>0
    assert stats['sourceVsResult']['changedPixels']>0
    # Background samples outside the face cannot be silently smoothed by this layer.
    assert stats['excludedWithoutConstraint']['changedPixels']>0
    panelw=480;panelh=round(h*panelw/w);sheet=Image.new('RGB',(panelw*3,panelh+32),'#202020');draw=ImageDraw.Draw(sheet)
    for i,(im,title) in enumerate([(image,'Original'),(reference_image,'Without sampled range'),(actual_image,'With sampled range')]):
        sheet.paste(im.convert('RGB').resize((panelw,panelh)),(i*panelw,32));draw.text((i*panelw+12,9),title,fill='white')
    sheet.save(manifest['comparison'])
    return {'status':'passed','scope':'Limited photometric exclusion evidence; not a subjective natural-retouch quality score',**stats}
if __name__=='__main__':
    print(json.dumps(verify(json.loads(Path(sys.argv[1]).read_text(encoding='utf-8')))))
