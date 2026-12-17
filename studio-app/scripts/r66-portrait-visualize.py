"""Recount R66 exports from native RGB, save contact sheets and pixel witnesses."""
import csv, runpy
from pathlib import Path
from functools import lru_cache
lib = runpy.run_path(str(Path(__file__).with_name('r66-portrait.py')))
import numpy as np
from PIL import Image, ImageDraw, ImageFont

OUT, read, sha = (lib[k] for k in ('OUT','read','sha'))
BG, FG, MUTED = '#101b29', '#f4f8fc', '#b5cce0'
MINT, GOLD, PINK = '#61efce', '#ffcf67', '#ff8ca7'
FEATURES = dict(CHIN_LENGTH='下巴长度', JAW_WIDTH='下颌宽度', NOSE_WIDTH='鼻翼宽度',
                EYE_HEIGHT='眼睛高度', EYE_WIDTH='眼睛宽度', FACE_WIDTH='脸宽')

@lru_cache(None)
def font(size,bold):
    return ImageFont.truetype('C:/Windows/Fonts/msyh'+('bd' if bold else '')+'.ttc',size)

def text(im,x,y,s,size=18,color=FG,bold=False,anchor='lm'):
    ImageDraw.Draw(im).text((x,y),s,font=font(size,bold),fill=color,anchor=anchor)

def emit(im,name):
    text(im,20,im.height-21,'Abiba Pauline   /   CC BY 4.0     ·     R66   /   形变导出与标注',14,MUTED)
    im.save(OUT/name,icc_profile=base.info['icc_profile'])

def overview():
    im=Image.new('RGB',(1240,1040),BG)
    text(im,20,32,'R66    逐人保护区   /   同一张实拍合影',26,FG,True)
    text(im,20,72,'1–6  已定位人物      7  顶部局部头部      绿色线框为独立计数区，黄色与粉色为另计的镜片和脸颊',18,MUTED)
    im.paste(base.resize((1200,900),Image.Resampling.LANCZOS),(20,98))
    draw=ImageDraw.Draw(im)
    def outline(poly,col):
        pts=[(20+round(x*1200/base.width),98+round(y*900/base.height)) for x,y in poly]
        for width,c in [(5,BG),(3,col)]:draw.line(pts+[pts[0]],fill=c,width=width,joint='curve')
    for points in p['cores'].values():outline(points,MINT)
    for k,c in [('blueLens',GOLD),('rearCheek',PINK)]:outline(p['extra'][k],c)
    for i,(x,y) in enumerate([(700,176),(392,179),(541,192),(743,29),(177,57),(280,146),(299,17)],1):
        x,y=20+int(x*1.5),98+int(y*1.5)
        draw.ellipse((x-18,y-18,x+18,y+18),fill=BG,outline=MINT,width=2)
        text(im,x,y-1,str(i),20,FG,True,'mm')
    emit(im,'overview.png')

def sheet(name,items,w,h,overlap):
    pitch=w+12
    im=Image.new('RGB',(3*pitch+28,108+sum(b[3]-b[1]+54 for _,b in items)+42),BG)
    title='遮挡交界   /   前景 1 号蓝镜片与后方 3 号脸颊' if overlap else '单人调整   /   前端规则放行的 7 组导出'
    text(im,20,30,title,25,FG,True)
    text(im,20,63,'原尺寸局部，前两列无标注。差异取每像素 RGB 最大绝对差，显示时放大并截断到 255。',16,MUTED)
    for j,lab in enumerate(['无目标基线','单项 +10%','差异 × 10   ·   线框为未选区' if overlap else '差异 × 32']):
        text(im,20+j*pitch,96,lab,18,FG,True)
    y=108
    for row,box in items:
        owner=row['owner'][-1]; direct=row['mode']=='direct'
        im1=base.crop(box); im2=lib['load_export'](records[row['name']]).crop(box)
        diff=lib['delta_image'](im1,im2).point(lambda v:min(255,v*(10 if overlap else 32))).convert('RGB')
        desc=('仅直送 Worker，前端拒绝' if direct else '规则放行')+'    /    '+owner+' 号 '+FEATURES[row['feature']]
        col=MINT
        if overlap:
            k,label,col=('blueLens','1 号镜片',GOLD) if owner=='3' else ('rearCheek','3 号脸颊',PINK)
            s=row['probes'][k]; pts=[(x-box[0],y-box[1]) for x,y in p['extra'][k]]
            ImageDraw.Draw(diff).line(pts+[pts[0]],fill=col,width=2,joint='curve')
            detail=f"{label}变化  {s['changed']:,} / {s['pixels']:,} px     ·     最大通道差  {s['maxChannel']}"
        else:
            detail=f"选中区变化  {row['ownerCoreChanged']:,} px     ·     其他 6 区各 0 px     ·     全图最大通道差  {row['maxChannel']}"
        text(im,20,y+26,desc,18,FG,True)
        text(im,im.width-20,y+26,detail,17,col,True,'rm')
        for j,crop in enumerate([im1,im2,diff]):im.paste(crop,(20+j*pitch,y+48))
        y+=54+im1.height
    emit(im,name)

def region(poly):
    if isinstance(poly[0],int):return (poly,None)
    m=lib['polygon']([tuple(pt) for pt in poly]); box=m.getbbox()
    return box,np.asarray(m.crop(box),dtype=bool)

def recount():
    sets={'visibleCores':p['cores'],'probes':{**p['extra'],**p['rectangles']},'detectorBoxes':p['detectionBoxes']}
    regions={(kind,key):region(pts) for kind,entries in sets.items() for key,pts in entries.items()}
    rgb=np.asarray(base,dtype=np.int16); examples=[]; matrix=[]
    assert len(rows)==len(p['cases'])==len(records)==16
    decisions={item['id']:item['decisions'] for item in read(OUT/'guard.json')['cases']}
    for c,row in zip(p['cases'],rows,strict=True):
        name,owner=c['name'],c['owner']; rec=records[name]
        assert name==row['name'] and row['owner']==owner
        if owner:
            assert decisions[owner][c['feature'] or 'zero']==c['guardError']
            assert bool(c['guardError'])==(c['mode']=='direct')
        assert bool(rec['geometrySteps'])==bool(c['feature'])
        img=lib['load_export'](rec); d=np.abs(rgb-np.asarray(img)).max(axis=2)
        assert np.count_nonzero(d)==row['allChanged'] and int(d.max())==row['maxChannel']
        if not c['feature']:assert not d.any() and row['pngMatchesBaseline'] and rec['result']['outputs'][0]['sha256']==next(iter(records.values()))['result']['outputs'][0]['sha256']
        else:assert row['visibleCores'][owner]['changed']>0
        for (kind,key),((x,y,r,b),mask) in regions.items():
            local=d[y:b,x:r]; pix=local if mask is None else local[mask]
            assert row[kind][key]==dict(pixels=pix.size,changed=np.count_nonzero(pix),maxChannel=int(pix.max()))
            other=(report['probeOwners'][key] if kind=='probes' else key)!=owner
            if other and c['mode']=='accepted':assert not pix.any()
            if other and c['mode']=='direct' and pix.any() and kind!='detectorBoxes':
                dy,dx=np.unravel_index(np.argmax(np.where(mask,local,0) if mask is not None else local),local.shape)
                pt=(x+int(dx),y+int(dy))
                examples.append(dict(case=name,region=key,xy=pt,baselineRGB=base.getpixel(pt),editedRGB=img.getpixel(pt),maxChannel=int(pix.max())))
        matrix.append([name,owner,row['allChanged']]+[row[k][key]['changed'] for k,key in regions])
    with (OUT/'people.csv').open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.writer(f);w.writerow(['case','selected','allChanged']+[k+'.'+key for k,key in regions]);w.writerows(matrix)
    return examples

def centered(row,w,h):
    l,t,r,b=row['bbox'];x=max(0,min(base.width-w,(l+r-w)//2));y=max(0,min(base.height-h,(t+b-h)//2))
    assert x<=l<r<=x+w and y<=t<b<=y+h
    return [x,y,x+w,y+h]

if __name__=='__main__':
    if not __debug__:raise ValueError('Run without -O')
    p=read(OUT/'protocol.json');lib['verify'](p)
    report=read(OUT/'report.json');rows=report['rows']
    assert report['protocolSha256']==sha(OUT/'protocol.json') and report['exportsSha256']==sha(OUT/'exports.json')
    records={i['name']:i for i in read(OUT/'exports.json')};base=lib['load_export'](records['base'])
    examples=recount();overview()
    accepted=[(r,centered(r,412,max(162,r['bbox'][3]-r['bbox'][1]+26))) for r in rows if r['mode']=='accepted']
    boundary=[(r,[2000,915,2450,1245]) for r in rows if r['mode']=='direct' or r['name']=='accepted-3-NOSE_WIDTH']
    sheet('accepted.png',accepted,412,None,False);sheet('occlusion.png',boundary,450,None,True)
    files=['report.json','overview.png','accepted.png','occlusion.png','people.csv']
    lib['save']('validation.json',dict(scriptSha256=sha(Path(__file__)),checkedExports=len(rows),
        checkedRegionsPerExport=len(p['cores'])+len(p['extra'])+len(p['rectangles'])+len(p['detectionBoxes']),
        maxDifferenceExamplesXYFromTopLeft0=examples,acceptedCrops={r['name']:box for r,box in accepted},
        occlusionCrop=boundary[0][1],sha256={f:sha(OUT/f) for f in files}))
    print(examples)
