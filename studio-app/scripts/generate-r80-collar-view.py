"""Generate the R80 collar comparison from the two original web exports, without SR."""
from pathlib import Path
import hashlib,io,json,os
from PIL import Image,ImageDraw,ImageFont
root=Path(__file__).resolve().parents[1]
read=lambda p:json.loads(p.read_bytes())

def checked(rec):
    path=root/rec['file']
    assert hashlib.sha256(path.read_bytes()).hexdigest()==rec['sha256'],path
    return path

report=read(root/'.run/r80-collar-ui-0d4cd0f7-bc74-4672-91a7-a1238232040c/report.json')
assert report['status']=='passed' and len(report['checks'])==5 and all(c['passed'] for c in report['checks'])
assert report['build']['sha256']==read(root/'verification/R80-EVIDENCE.json')['receipts']['build']['sha256']
spec=read(checked(report['extension']))
box=read(checked(spec['trial']))['box']
old=read(checked(spec['reference']))
board=Image.new('RGB',(836,804),'#1c2023'); draw=ImageDraw.Draw(board)
font=lambda n:ImageFont.truetype(str(Path(os.environ['WINDIR'])/'Fonts/msyh.ttc'),n)
for i,rec in enumerate((old,report)):
    out=rec['checks'][3]['result']['repairExport']
    with Image.open(checked(out)) as im:
        assert im.size==(4024,6024) and im.mode=='RGBA'
        crop=im.crop(box).resize((400,320),Image.Resampling.NEAREST)
    for j,bg in enumerate(('white','black')):
        x=12+i*412; y=8+j*368
        draw.text((x,y),['补修前  ·  18 笔','补修后  ·  20 笔'][i]+'    /    '+['白底','黑底'][j],font=font(17),fill='#f1f4f5')
        result=Image.new('RGB',crop.size,bg); result.paste(crop,mask=crop.getchannel('A'));board.paste(result,(x,y+32))
draw.text((12,741),'原尺寸 PNG 局部放大 200%    ·    观察颈侧和衣领外缘，检查下端暗线与衣褶。',font=font(16),fill='#e5e9ed')
draw.text((12,773),'pu.photograph   /   Cinematic Portrait in Golden Hour   /   CC BY-SA 4.0   /   cropped, masked and composited',font=font(13),fill='#c4ccd1')
buf=io.BytesIO();board.save(buf,format='PNG');out=root/'verification/R80-COLLAR-WEB.png'
if out.exists(): assert out.read_bytes()==buf.getvalue()
else:
    with out.open('xb') as f:f.write(buf.getvalue())
print(hashlib.sha256(buf.getvalue()).hexdigest())
