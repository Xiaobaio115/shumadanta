"""Create a readable contact sheet using actual accepted R6 output files."""
from pathlib import Path
import json,sys
from PIL import Image,ImageDraw,ImageFont,ImageOps
f=Path(sys.argv[1]);e=json.loads(f.read_text(encoding='utf-8'));cases={r['name']:r for r in e['cases']}
keys=['r6-ui-preview','r6-ui-export','r6-text','r6-star','r6-heart','r6-combined']
selected=[cases[k] for k in keys if k in cases]
if not selected:selected=list(cases.values())[:6]
font=ImageFont.truetype('C:/Windows/Fonts/msyh.ttc',20)
small=ImageFont.truetype('C:/Windows/Fonts/msyh.ttc',14)
w,h=900,350*len(selected)+70
out=Image.new('RGB',(w,h),'#191B20');d=ImageDraw.Draw(out)
d.text((20,18),'R6 实际导出检查 · 左为原图，右为处理结果',font=font,fill='#EEEEF1')
for i,r in enumerate(selected):
    y=70+i*350
    d.text((20,y),r['name'],font=small,fill='#E3B278')
    for j,p in enumerate([r['source'],r['path']]):
        image=Image.open(p).convert('RGBA');image.thumbnail((420,300),Image.Resampling.LANCZOS)
        canvas=Image.new('RGB',(420,300),'#383C44');draw=ImageDraw.Draw(canvas)
        for yy in range(0,300,16):
            for xx in range(0,420,16):
                if (xx//16+yy//16)%2:draw.rectangle((xx,yy,xx+15,yy+15),fill='#444953')
        canvas.paste(image,((420-image.width)//2,(300-image.height)//2),image)
        out.paste(canvas,(20+j*440,y+28))
path=f.with_name('r6-actual-output-comparison.png');out.save(path);print(path)
