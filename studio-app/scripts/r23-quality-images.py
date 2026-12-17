"""Independent, bounded-memory oracle for real high-resolution portrait exports."""
import argparse, hashlib, json, math, sqlite3
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageOps
ROOT=Path(__file__).resolve().parent.parent

def sha(path):
    with Path(path).open('rb') as handle: return hashlib.file_digest(handle,'sha256').hexdigest()

def write(path,value):
    Path(path).write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')

def prepare(directory):
    directory=Path(directory);directory.mkdir(parents=True,exist_ok=True)
    manifest=json.loads((ROOT/'verification/r23-samples/manifest.json').read_text(encoding='utf-8'))
    preflight=json.loads((ROOT/'verification/r23-preflight/report.json').read_text(encoding='utf-8'))
    fixtures=[]
    for source in manifest['samples']:
        if source['status']!='downloaded' or 'portrait' not in source['kind']: continue
        file=ROOT/source['localPath']
        assert sha(file)==source['sha256']
        probe=next((s for s in preflight['samples'] if s['file']==source['localPath'] and s['status']=='decoded'),None)
        assert probe, 'Completed preflight required for '+source['filename']
        fixtures.append({'id':file.stem,'sourceId':source['id'],'source':str(file),'file':str(file),
                         'sourceSha256':source['sha256'],'sha256':source['sha256'],'sourceRecord':source,
                         'size':[probe['metadata']['width'],probe['metadata']['height']],
                         'synthetic':False,'variant':'original','provenance':'verification/r23-samples/manifest.json'})
    assert fixtures,'No completed real portrait samples'
    dest=directory/'manifest.json';write(dest,{'fixtures':fixtures})
    print(json.dumps({'manifest':str(dest),'count':len(fixtures)}))

def metric(reference,output,mask):
    assert reference.size==output.size
    assert mask['kind']=='PROTECTED_RADIAL' and not mask['inverted'] and mask['protection']==1
    width,height=reference.size
    dx,dy=mask['x2']-mask['x1'],mask['y2']-mask['y1']
    x=(np.arange(width,dtype=np.float64)[None,:]+.5)/width
    u=(x-mask['x1'])/dx
    result={'size':[width,height],'outsidePixels':0,'outsideMaxChange':0,'insidePixels':0,
            'insideChangedPixels':0,'insideMaxChange':0,'protectedCores':{},'tileRows':64}
    total_change=0
    for feature in mask['features']:
        if feature['enabled']: result['protectedCores'][feature['id']]={'pixels':0,'maxChange':0}
    for top in range(0,height,64):
        bottom=min(top+64,height)
        y=(np.arange(top,bottom,dtype=np.float64)[:,None]+.5)/height
        v=(y-mask['y1'])/dy
        radius=np.hypot((x-(mask['x1']+dx/2))/(dx/2),(y-(mask['y1']+dy/2))/(dy/2))
        outside=radius>1.00001;inside=radius<.99999
        a=np.asarray(reference.crop((0,top,width,bottom)).convert('RGB'),dtype=np.int16)
        b=np.asarray(output.crop((0,top,width,bottom)).convert('RGB'),dtype=np.int16)
        diff=np.abs(b-a);maximum=diff.max(axis=2)
        result['outsidePixels']+=int(outside.sum());result['insidePixels']+=int(inside.sum())
        if outside.any(): result['outsideMaxChange']=max(result['outsideMaxChange'],int(maximum[outside].max()))
        if inside.any():
            result['insideChangedPixels']+=int(np.count_nonzero(maximum[inside]))
            result['insideMaxChange']=max(result['insideMaxChange'],int(maximum[inside].max()))
            total_change+=int(diff[inside].sum())
        for feature in mask['features']:
            if not feature['enabled']: continue
            angle=math.radians(feature['angle']);c,s=math.cos(angle),math.sin(angle)
            rx,ry=u-feature['x'],v-feature['y']
            core=np.hypot((c*rx+s*ry)/feature['rx'],(-s*rx+c*ry)/feature['ry'])<.64
            stats=result['protectedCores'][feature['id']];stats['pixels']+=int(core.sum())
            if core.any():stats['maxChange']=max(stats['maxChange'],int(maximum[core].max()))
    assert result['outsidePixels']>0 and result['insidePixels']>0
    assert result['outsideMaxChange']==0,'Retouch leaked outside mask'
    assert result['insideChangedPixels']>0,'Unchanged beauty result'
    assert all(s['pixels']>0 and s['maxChange']==0 for s in result['protectedCores'].values()),'Protected eye/lip pixels changed'
    result['insideChangedFraction']=result['insideChangedPixels']/result['insidePixels']
    result['insideMeanChannelChange']=total_change/(result['insidePixels']*3)
    return result

def inspect(record_file,out_dir):
    record=json.loads(Path(record_file).read_text(encoding='utf-8'));fixture=record['fixture'];out_dir=Path(out_dir)
    assert sha(fixture['source'])==fixture['sourceSha256'] and sha(fixture['file'])==fixture['sha256']
    layers=record['recipe']['localAdjustments'];assert len(layers)==1
    layer=layers[0];assert layer['kind']=='LOCAL_RETOUCH' and layer['params']['amount']==.26 and layer['params']['skinRange']['enabled']
    with Image.open(record['reference']) as reference,Image.open(record['output']) as output:
        assert list(reference.size)==fixture['size'] and reference.format==output.format=='PNG'
        a,b=reference.info.get('icc_profile'),output.info.get('icc_profile')
        assert a and b and a[:24]+a[36:]==b[:24]+b[36:],'ICC color data differs'
        result=metric(reference,output,layer['mask'])
        width,height=reference.size;mask=layer['mask'];dx,dy=mask['x2']-mask['x1'],mask['y2']-mask['y1']
        box=(max(0,math.floor((mask['x1']-.1*dx)*width)),max(0,math.floor((mask['y1']-.1*dy)*height)),
             min(width,math.ceil((mask['x2']+.1*dx)*width)),min(height,math.ceil((mask['y2']+.1*dy)*height)))
        before=reference.crop(box).convert('RGB');after=output.crop(box).convert('RGB')
        diff=Image.fromarray(np.clip(np.abs(np.asarray(after,dtype=np.int16)-np.asarray(before,dtype=np.int16))*12,0,255).astype(np.uint8))
        scale=min(1,600/before.width);size=(round(before.width*scale),round(before.height*scale))
        sheet=Image.new('RGB',(size[0]*3,size[1]+52),'#202020');draw=ImageDraw.Draw(sheet)
        for column,(image,label) in enumerate(((before,'No beauty'),(after,'Natural beauty'),(diff,'Difference x12'))):
            sheet.paste(image.resize(size,Image.Resampling.LANCZOS),(column*size[0],46));draw.text((column*size[0]+8,8),label,fill='white')
        dest=out_dir/(fixture['id']+'-face.png');sheet.save(dest)
        overview=Image.new('RGB',(1200,900),'#202020')
        for i,image in enumerate((reference,output)):
            tile=image.convert('RGB');tile.thumbnail((590,850));overview.paste(tile,(i*600+(600-tile.width)//2,40))
        overview_path=out_dir/(fixture['id']+'-overview.jpg');overview.save(overview_path,quality=95)
        # Native-pixel crops, no resizing: the overview cannot stand in for 100% review.
        sample=layer['params']['skinRange'];cx=round(sample['sampleX']*width);cy=round(sample['sampleY']*height)
        left=max(0,min(width-384,cx-192));top=max(0,min(height-384,cy-192));native_box=(left,top,min(width,left+384),min(height,top+384))
        nw,nh=native_box[2]-left,native_box[3]-top
        native=Image.new('RGB',(nw*2,nh+32),'#202020');nd=ImageDraw.Draw(native)
        for i,image in enumerate((reference,output)):
            native.paste(image.crop(native_box).convert('RGB'),(i*nw,32));nd.text((i*nw+8,8),'100% '+('original' if i==0 else 'beauty'),fill='white')
        native_path=out_dir/(fixture['id']+'-native-cheek.png');native.save(native_path)
        result.update(status='passed',comparison=dest.relative_to(ROOT).as_posix(),overview=overview_path.relative_to(ROOT).as_posix(),
                      cropBox=list(box),nativeCropBox=list(native_box),nativeComparison=native_path.relative_to(ROOT).as_posix(),displayScale=scale,sourceUnchanged=True,fixtureUnchanged=True)
    write(out_dir/(fixture['id']+'-metrics.json'),result);print(json.dumps(result))

def resources(database):
    with sqlite3.connect(Path(database).resolve().as_uri()+'?mode=ro',uri=True) as db:
        rows=db.execute('SELECT job_id, metrics_json FROM job_attempt').fetchall()
    jobs=[{'jobId':job_id, **json.loads(metrics or '{}')} for job_id,metrics in rows]
    peak=max((item.get('peakRssBytes',0) for item in jobs),default=0)
    assert 0 < peak <= 2048 * 1024**2, 'Missing or over-budget worker resource evidence'
    print(json.dumps({'peakRssBytes':peak,'attemptCount':len(jobs),'attempts':jobs}))

def selftest():
    mask={'kind':'PROTECTED_RADIAL','inverted':False,'protection':1,'x1':.1,'y1':.1,'x2':.9,'y2':.9,
          'features':[{'id':name,'x':x,'y':y,'rx':.13,'ry':.1,'angle':0,'enabled':True} for name,x,y in [('eye-1',.3,.3),('eye-2',.7,.3),('mouth',.5,.7)]]}
    reference=Image.new('RGB',(100,100),(100,100,100));output=reference.copy();output.putpixel((30,50),(110,110,110))
    valid=metric(reference,output,mask);assert valid['insideChangedPixels']==1
    rejected=[]
    for name,x,y in [('outside',0,0),('eye',34,34),('mouth',50,66)]:
        bad=output.copy();bad.putpixel((x,y),(130,130,130))
        try:metric(reference,bad,mask)
        except AssertionError:rejected.append(name)
    try:metric(reference,reference,mask)
    except AssertionError:rejected.append('unchanged')
    assert rejected==['outside','eye','mouth','unchanged']
    print(json.dumps({'status':'passed','mutationsRejected':rejected,'crossTileBoundaryChecked':True}))

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('action',choices=['prepare','inspect','selftest','resources']);parser.add_argument('paths',nargs='*')
    args=parser.parse_args();globals()[args.action](*args.paths)
