"""Recheck R72 jobs and compare decoded RGB using R70's read-only region definitions."""
from pathlib import Path
import hashlib,json,runpy,csv
import numpy as np
from PIL import Image,ImageDraw,ImageFont
root=Path(__file__).resolve().parents[1];out=root/'verification/r72-group';old=root/'verification/r70-group'
read=lambda p:json.loads(p.read_text('utf-8-sig'))
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
data=read(out/'jobs.json');plan=read(out/'recipes.json');prior=read(old/'jobs.json');oldmetrics=read(old/'metrics.json');folder=root/data['run']
assert sha(out/'recipes.json')==data['planSha256']==sha(folder/'plan.json')
for name,h in data['hashes'].items():
    path=folder/'fixture'/Path(name).relative_to('frontend') if name.startswith('frontend/') else root/name
    assert sha(path)==h,name
assert sha(root/'scripts/r70-group-measure.py')==oldmetrics['scriptSha256']
a=runpy.run_path(str(root/'scripts/r70-group-measure.py'))
oldplan=read(old/'recipes.json');areas,_=a['regions'](oldplan);assert {k:len(v) for k,v in areas.items()}==oldmetrics['areas']
items=data['results'];assert len(items)==14
for tag,item in items.items():
    task=root/item['task'];assert sha(task)==item['taskSha256']
    req=read(task)['job'];assert req['type']=='EXPORT' and req['request']['options']['format']=='PNG'
    expected=(oldplan['cases']['base']['recipe'] if tag=='base' else plan['cases'][tag]['recipe'] if tag in plan['cases'] else plan['controls'][tag])
    assert req['request']['recipe']==expected
    result,=item['result']['outputs'];assert folder/result['tempKey']==root/item['png'] and sha(root/item['png'])==result['sha256']
load=lambda tag:a['openrgb'](items[tag]);base=load('base');assert base.size==(3088,2316)
rows={};pairs={};rgb={};historical={}
for tag in items:
    img=load(tag);assert img.size==base.size
    rgb[tag]=hashlib.sha256(img.tobytes()).hexdigest();s=rows[tag]=a['stats'](a['delta'](img,base),areas)
    assert not s['outsideCount'] and not s['otherCores']['changed'] and not s['lips']['changed']
    print(tag,*(s[k]['changed'] for k in ['all','cores','eye','brow','lips','blueLens','foregroundBlueLensCore']))
for k,t in [('base','base'),('legacyForward','separate'),('together','together'),('forward','check3'),('forwardOff1','together-off1'),('forwardOff3','together-off3')]:
    historical[k]=dict(r70=t,equal=rgb[k]==oldmetrics['rgbSha256'][t]);assert historical[k]['equal'],k
for x,y in [('forward','legacyForward'),('forward','together'),('forwardAll','forward'),('reverse','legacyReverse'),('reverseAll','reverse'),('reverseAll','together'),('reverse','forward'),('reverseMixed','mixed'),('forwardOff1','forward'),('forwardOff3','forward'),('reverseOff1','reverse'),('reverseOff3','reverse'),('reverseOff1','forwardOff1'),('reverseOff3','forwardOff3')]:
    d=a['delta'](load(x),load(y));p=pairs[x+' vs '+y]=a['stats'](d,areas)
    if p['all']['changed']<=100:
        p['samplesXYDelta']=[[int(i%3088),int(i//3088),int(d[i])] for i in np.flatnonzero(d)]
    print(x,y,p['all'],p['cores'],'overlap',p['overlap']['changed'])
for tag in ['together','forward','forwardAll','reverseAll','mixed','reverseMixed','forwardOff3','reverseOff3']:assert not rows[tag]['cores']['changed'],tag
for tag in ['legacyForward','legacyReverse','reverse','reverseOff1','forwardOff1']:assert rows[tag]['cores']==oldmetrics['versusBase']['separate']['cores'],tag
for key in ['reverse vs legacyReverse','forward vs together','forwardAll vs forward','reverseOff1 vs forwardOff1','reverseOff3 vs forwardOff3']:assert not pairs[key]['all']['changed'],key
assert not pairs['reverseAll vs together']['cores']['changed']
summary={'run':data['run'],'measurementSha256':sha(Path(__file__)),'sourceSha256':oldmetrics['sourceSha256'],'exports':len(items),'rgbSha256':rgb,'R70Matches':historical,'areas':oldmetrics['areas'],'versusBase':rows,'comparisons':pairs}
(out/'metrics.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
with (out/'comparisons.csv').open('w',encoding='utf-8-sig',newline='') as f:
    w=csv.writer(f);fields=['all','cores','1.eye-1','otherCores','eye','brow','lips','overlap','cross','crossOutside1','blueLens','lensInCore','foregroundBlueLensCore']
    w.writerow(['left','right',*[k+'_'+v for k in fields for v in ('changed','peak','ge2')]])
    for group in [rows,pairs]:
        for name,s in group.items():w.writerow([*(name.split(' vs ') if group is pairs else [name,'base']),*[s[k][v] for k in fields for v in ('changed','peak','ge2')]])
canvas=Image.new('RGB',(1164,742),'#f6f8fb');draw=ImageDraw.Draw(canvas)
def text(x,y,t,size=17,b=False):draw.text((x,y),t,fill='#172c48',font=ImageFont.truetype('C:/Windows/Fonts/msyh'+('bd' if b else '')+'.ttc',size))
text(26,16,'R72   /   先加后排 3 号，再加前排 1 号，需开启双向保护',25,True)
text(26,57,'上排为生产 Worker 导出原尺寸裁片。下排橙色标示眼眉核心内相对无柔肤基线有变化的像素。')
box=(2157,894,2413,1150);tile=base.crop(box);core=np.isin(areas['crossTile'],areas['1.eye-1']).reshape(256,256)
edge=core.copy();edge[1:-1,1:-1]&=~(core[:-2,1:-1]&core[2:,1:-1]&core[1:-1,:-2]&core[1:-1,2:])
for j,(name,label) in enumerate([('legacyForward','旧配方  1 → 3'),('forward','新增层默认共享  1 → 3'),('reverse','新增层默认共享  3 → 1'),('reverseAll','全部互保  3 → 1')]):
    x=26+285*j;text(x,94,label,18,True);crop=load(name).crop(box);canvas.paste(crop,(x,130));hit=a['delta'](crop,tile).reshape(256,256)>0
    v=np.array(tile)//2;v[edge]=[100,255,215];v[core&hit]=[255,99,47];canvas.paste(Image.fromarray(v),(x,396))
    m=rows[name]['cores'];assert int((core&hit).sum())==m['changed'];text(x,664,f"{m['changed']:,} px    最大差 {m['peak']}/255",18,True)
text(26,704,'青线为 1 号画面左侧眼眉核心边界。3 → 1 的两列只改变原有 3 号层的共享开关，图层顺序相同。',16)
canvas.save(out/'comparison.png')
