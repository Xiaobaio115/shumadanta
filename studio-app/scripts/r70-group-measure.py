"""Verify rendered artifacts and measure RGB deltas. Never imports the Worker mask code."""
from pathlib import Path
import csv,hashlib,json,math
import numpy as np
from PIL import Image,ImageChops,ImageDraw,ImageFont
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'verification/r70-group'
read=lambda p:json.loads(p.read_text('utf-8-sig'))
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
W,H=3088,2316
P=read(ROOT/'verification/r66-portrait/protocol.json')
D=read(ROOT/'verification/r40-beauty-sampling-live/group-actual-face-landmarks.json')['detection']
assert P['source']['sha256']==D['sourceSha256']

def rect(box):
    x,y,r,b=box
    return (np.arange(y,b,dtype='i')[:,None]*W+np.arange(x,r,dtype='i')).ravel()

def poly(points):
    im=Image.new('1',(W,H));ImageDraw.Draw(im).polygon([tuple(v) for v in points],fill=1)
    return np.flatnonzero(np.asarray(im)).astype('i')

def union(regions):
    used=np.zeros(H*W,bool)
    for ids in regions:used[ids]=True
    return np.flatnonzero(used).astype('i')

def regions(plan):
    # Compute on the source grid, including the portions of a feature outside its own oval.
    areas={};ovals={};cores={};mesh={}
    ls=plan['cases']['balanced']['recipe']['localAdjustments']
    for i,(layer,face) in enumerate(zip(ls,D['faces']),1):
        m=layer['mask'];assert m['protection']==1 and not m['inverted']
        w=(m['x2']-m['x1'])*W;h=(m['y2']-m['y1'])*H
        x0=m['x1']*W;y0=m['y1']*H
        for f in [None,*m['features']]:
            if f:
                assert f['enabled'];cx=f['x'];cy=f['y'];a=math.radians(f['angle']);rx=f['rx'];ry=f['ry'];k=.65
            else:cx=cy=rx=ry=.5;a=0;k=1
            pad=max(rx,ry)*k
            xs=np.arange(max(0,int(x0+(cx-pad)*w)-2),min(W,int(x0+(cx+pad)*w)+3))
            ys=np.arange(max(0,int(y0+(cy-pad)*h)-2),min(H,int(y0+(cy+pad)*h)+3))
            dx=(xs[None,:]+.5-x0)/w-cx;dy=(ys[:,None]+.5-y0)/h-cy
            c,s=math.cos(a),math.sin(a)
            r2=((dx*c+dy*s)/rx)**2+((dy*c-dx*s)/ry)**2
            y,x=np.where(r2<=k*k if f else r2<1)
            ids=(ys[y]*W+xs[x]).astype('i')
            if f:cores[f'{i}.{f["id"]}']=ids
            else:ovals[i]=ids
        for k,contour in plan['contours'].items():
            if k=='oval':continue
            points=[(round(face['mesh'][j][0]*W-.5),round(face['mesh'][j][1]*H-.5)) for j in contour]
            mesh[f'{i}.{k}']=poly(points)
    areas['cores']=union(cores.values());areas['ovals']=union(ovals.values())
    areas['overlap']=np.intersect1d(ovals[1],ovals[3],assume_unique=True)
    areas['cross']=np.intersect1d(cores['1.eye-1'],ovals[3],assume_unique=True)
    areas['crossOutside1']=np.setdiff1d(areas['cross'],ovals[1],assume_unique=True)
    for key in ['eye','brow','lips']:
        areas[key]=union(v for name,v in mesh.items() if name.split('.')[1].startswith(key))
    areas.update(cores);areas.update(mesh)
    areas.update({k:poly(v) for k,v in {**P['cores'],**P['extra']}.items()})
    areas.update({k:rect(v) for k,v in P['rectangles'].items()})
    areas['rimPatch']=rect((2134,1036,2159,1061));areas['cheekPatch']=rect((2163,1124,2188,1149))
    areas['lensInCore']=np.intersect1d(areas['blueLens'],areas['1.eye-1'],assume_unique=True)
    areas['crossTile']=rect((2157,894,2413,1150))
    areas['otherCores']=np.setdiff1d(areas['cores'],areas['1.eye-1'],assume_unique=True)
    return areas,ovals

def openrgb(item):
    with Image.open(ROOT/item['png']) as img:
        assert img.mode=='RGB' and img.format=='PNG';return img.copy()

def delta(a,b):
    diff=ImageChops.difference(a,b);r,g,b=diff.split()
    return np.asarray(ImageChops.lighter(ImageChops.lighter(r,g),b)).ravel()

def count(d):return dict(changed=int(np.count_nonzero(d)),peak=int(d.max(initial=0)),ge2=int(np.count_nonzero(d>=2)))

def stats(d,areas):
    result={'all':count(d)}
    for name,idx in areas.items():result[name]=count(d[idx])
    result['outsideCount']=result['all']['changed']-result['ovals']['changed']
    if result['cores']['changed']:
        active=areas['cores'];v=d[active];idx=int(active[v.argmax()]);yy,xx=np.divmod(active[v>0],W)
        result['corePeakXY']=[idx%W,idx//W];result['coreBoundsInclusive']=[int(xx.min()),int(yy.min()),int(xx.max()),int(yy.max())]
    return result

def panel(items,areas,rows):
    # At 1:1. Rightmost views are binary location overlays, never simulated colour edits.
    canvas=Image.new('RGB',(1196,760),'#f5f6f8');draw=ImageDraw.Draw(canvas)
    font=lambda n,b=False: ImageFont.truetype('C:/Windows/Fonts/msyh'+('bd' if b else '')+'.ttc',n)
    def text(x,y,t,n=17,b=False):draw.text((x,y),t,font=font(n,b),fill='#192f42')
    text(28,16,'R70   /   同一合影，同一对脸，分次创建会改变保护结果',25,True)
    text(28,58,'前排 1 号左侧眼眉与后排 3 号选区交叠。原尺寸 256 × 256，左上角 (2157, 894)。',17)
    box=(2157,894,2413,1150);tile=areas['crossTile'];base=openrgb(items['base']).crop(box)
    def mask(k):return np.isin(tile,areas[k]).reshape(256,256)
    core=mask('1.eye-1')
    def overlay(view,changed):
        a=np.array(view,dtype=float)*.5
        edge=core.copy();edge[1:-1,1:-1]&=~(core[:-2,1:-1]&core[2:,1:-1]&core[1:-1,:-2]&core[1:-1,2:])
        a[edge]=[100,255,215];a[changed&core]=[255,99,47]
        return Image.fromarray(a.astype('uint8'))
    for j,(key,label) in enumerate([('together','同选 1、3 号'),('separate','先选 1 号，再选 3 号'),('together-off1','同选，临时关 1 号'),('new-balanced-off1','新标准档，临时关 1 号')]):
        x=28+j*295;text(x,99,label,17,True)
        crop=openrgb(items[key]).crop(box);canvas.paste(crop,(x,131));crop.save(OUT/(key+'-crop.png'))
        hit=delta(crop,base).reshape(256,256)>0;canvas.paste(overlay(base,hit),(x,402))
        score=rows[key]['1.eye-1'];text(x,672,f"{score['changed']:,} px   ·   最大差 {score['peak']}/255",17,True)
    text(28,715,'上排为 Worker 成片局部。下排压暗底图，青线标出眼眉核心边界，橙色标出该核心内相对无柔肤基线变化的位置。',16)
    canvas.save(OUT/'comparison.png')

def main():
    items={};cases={};details=[];plans=[];digests={}
    for prefix in ['', 'current-', 'switch-']:
        data=read(OUT/(prefix+'jobs.json'));plan=read(OUT/(prefix+'recipes.json'));plans.append(plan)
        assert sha(OUT/(prefix+'recipes.json'))==data['planSha256']
        for file,h in data['hashes'].items():assert sha(ROOT/file)==h,file
        for tag,item in data['results'].items():
            task=ROOT/item['task'];assert sha(task)==item['taskSha256']
            req=read(task)['job']['request'];result=item['result'];file=ROOT/item['png']
            assert file.resolve().is_relative_to((ROOT/data['run']).resolve())
            for output in result['outputs']:assert sha(ROOT/data['run']/output['tempKey'])==output['sha256']
            if tag=='proxy':continue
            assert file==ROOT/data['run']/result['outputs'][0]['tempKey'] and result['outputs'][0]['mime']=='image/png'
            case=plan['cases'][item['case']];assert req['recipe']==case['recipe']
            if 'detailRegion' in req:assert req['draftHash']==case['draftHash']
            items[tag]=item
        cases.update(plan['cases']);details+=plan['details']
    areas,ovals=regions(plans[0]);base=openrgb(items['base']);assert base.size==(W,H)
    rows={};pairs={};tiles={};switches={}
    for name in cases:
        img=openrgb(items[name]);digests[name]=hashlib.sha256(img.tobytes()).hexdigest()
        d=delta(img,base);rows[name]=stats(d,areas);assert not rows[name]['outsideCount']
        s=rows[name];print(name,s['all']['changed'],s['cores']['changed'],s['cores']['peak'],s['eye']['changed'],s['brow']['changed'],s['blueLens']['changed'],flush=True)
        if '-off' not in name:continue
        current,num=name.rsplit('-off',1);n=int(num)
        change=delta(img,openrgb(items[current]));p=stats(change,areas);pairs[name]=p
        p['outsideTargetOval']=p['all']['changed']-count(change[ovals[n]])['changed']
        p['foreignCores']=sum(p[f'{i}.{k}']['changed'] for i in range(1,7) if i!=n for k in ['eye-1','eye-2','mouth'])
        box=cases[name]['focus'];x,y=box['left'],box['top'];focus=rect((x,y,x+256,y+256))
        p['autoCoreChanges']=count(change[np.intersect1d(focus,areas['cores'],assume_unique=True)])
        p['autoChanges']=count(change[focus]);p['warning']=cases[current]['sharesWarning'][next(i for i,l in enumerate(cases[name]['recipe']['localAdjustments']) if not l['enabled'])]
    for a,b in [('check1','separate'),('check3','together'),('check3','separate'),('separate','together'),('mixed','separate'),('balanced','new-balanced'),('together-guard','together-off1'),('balanced-guard','balanced-off1'),('new-balanced-guard','new-balanced-off1'),('together-zero','together-off1'),('balanced-zero','balanced-off1'),('together-tinySolo','base'),('balanced-tinySolo','base'),('separate-off1','together-off1'),('separate-off3','together-off3')]:
        switches[a+' vs '+b]=stats(delta(openrgb(items[a]),openrgb(items[b])),areas)
    for name in ['balanced','together']:
        assert digests[name+'-zero']==digests[name+'-off1'] and digests[name+'-tinySolo']==digests['base']
    for desc in details:
        case=desc['id'];tag=case+'-'+desc['location'];item=items[tag];box=desc['box'];m=item['result']['metrics']
        assert box==m['detailRegion'] and m['effectivePreviewQuality']=='EXACT' and (m['workingWidth'],m['workingHeight'])==(W,H)
        x,y=box['left'],box['top'];tile=openrgb(item);assert tile.size==(256,256)
        diff=delta(tile,openrgb(items[case]).crop((x,y,x+256,y+256)));assert not diff.any()
        tiles[tag]=dict(box=box,fullExportMismatch=count(diff),rgbSha256=hashlib.sha256(tile.tobytes()).hexdigest())
    assert len(items)==len(cases)+len(details)
    result=dict(scriptSha256=sha(Path(__file__)),width=W,height=H,sourceSha256=D['sourceSha256'],exports=len(cases),exactPreviews=len(tiles),
                areas={k:len(v) for k,v in areas.items()},versusBase=rows,currentVersusOff=pairs,controls=switches,tiles=tiles,rgbSha256=digests)
    (OUT/'metrics.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
    with (OUT/'comparisons.csv').open('w',newline='',encoding='utf-8-sig') as f:
        writer=csv.writer(f);fields=['all','cores','1.eye-1','otherCores','eye','brow','lips','cross','crossOutside1','overlap','blueLens','lensInCore','foregroundBlueLensCore','rearGreenLensCore','rimPatch','cheekPatch','rearCheek','partial-7']
        writer.writerow(['left','right',*[k+'_'+v for k in fields for v in ('changed','peak')],'outsideTargetOval','foreignCores','autoCoreChanges','warning'])
        for group in (rows,pairs,switches):
            for key,s in group.items():
                a,b=key.split(' vs ') if group is switches else (key,key.split('-off')[0] if group is pairs else 'base')
                writer.writerow([a,b,*[s[k][v] for k in fields for v in ('changed','peak')],s.get('outsideTargetOval'),s.get('foreignCores'),s.get('autoCoreChanges',{}).get('changed'),s.get('warning')])
    panel(items,areas,rows)
if __name__=='__main__':main()

