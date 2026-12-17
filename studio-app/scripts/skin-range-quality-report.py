"""Create face-crop comparison artifacts from accepted production downloads only."""
from pathlib import Path
import json, sys, math
from PIL import Image, ImageDraw
app=Path(__file__).resolve().parents[1]
report=json.loads((app/'verification/r10-release-e2e.json').read_text(encoding='utf-8'))
assert report['status']=='passed'
out=app/'verification/r10-quality';out.mkdir(exist_ok=True)
records=[]
for record in report['skinRange']['samples']:
    source=record['sourceMetadata'];im=Image.open(record['source']);w,h=im.size;m=record['recipe']['localAdjustments'][0]['mask']
    margin=.12;dx=m['x2']-m['x1'];dy=m['y2']-m['y1']
    box=(max(0,math.floor((m['x1']-dx*margin)*w)),max(0,math.floor((m['y1']-dy*margin)*h)),min(w,math.ceil((m['x2']+dx*margin)*w)),min(h,math.ceil((m['y2']+dy*margin)*h)))
    cw,ch=box[2]-box[0],box[3]-box[1];scale=min(3,440/cw);pw,ph=round(cw*scale),round(ch*scale)
    sheet=Image.new('RGB',(pw*3,ph+44),'#202020');draw=ImageDraw.Draw(sheet)
    for index,(file,label) in enumerate([(record['source'],'Original'),(record['reference'],'Range disabled'),(record['output'],'Range enabled')]):
        crop=Image.open(file).convert('RGB').crop(box).resize((pw,ph),Image.Resampling.NEAREST)
        sheet.paste(crop,(index*pw,44));draw.text((index*pw+8,8),label,fill='white');draw.text((index*pw+8,24),str(cw)+'x'+str(ch)+' crop; '+str(round(scale,2))+'x display',fill='#cccccc')
    file=out/(source['id']+'-face.png');sheet.save(file)
    records.append({'sourceId':source['id'],'photoId':record['photoId'],'cropBox':box,'displayScale':scale,'comparison':str(file.relative_to(app)).replace('\\','/'),'pixels':record['pixels'],'recipe':record['recipe']})
summary={'status':'passed','scope':'Three distinct public portraits; no subjective beauty acceptance or dataset-wide guarantee','sourceReport':report['runDirectory'],'records':records}
(out/'summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(json.dumps({'status':'passed','comparisons':[r['comparison'] for r in records]}))
