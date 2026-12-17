"""Create a review sheet from actual R4 export artifacts; never substitute rendered fixtures."""
from pathlib import Path
import json
import sys
from PIL import Image, ImageDraw, ImageOps

manifest = Path(sys.argv[1])
record = json.loads(manifest.read_text(encoding='utf-8'))
cases = record['cases'] if 'cases' in record else record['retouch']['cases']
portrait = next(c for c in cases if c['name'] == 'r4-native-retouch')
texture = next(c for c in cases if c['name'] == 'r4-alpha-brush')
sheet = Image.new('RGB', (1040, 760), '#1c1e22')
draw = ImageDraw.Draw(sheet)
draw.text((20, 12), 'R4 actual PNG outputs | Original (left) / Retouch (right)', fill='white')
for row, case in enumerate([portrait, texture]):
    for col, key in enumerate(['source', 'path']):
        with Image.open(case[key]) as image:
            image = ImageOps.exif_transpose(image).convert('RGBA')
            if row == 0:
                w,h=image.size
                image=image.crop((int(w*.30),int(h*.12),int(w*.67),int(h*.36)))
            scale=min(480/image.width,300/image.height)
            image=image.resize((max(1,round(image.width*scale)),max(1,round(image.height*scale))), Image.Resampling.NEAREST)
            base=Image.new('RGBA',image.size, '#777777')
            base.alpha_composite(image)
            x,y=20+col*520, 60+row*350
            sheet.paste(base.convert('RGB'),(x,y))
            draw.text((x,y-20), ('Portrait crop; nearest-neighbor display' if row==0 else 'Synthetic texture / alpha; gray backing'), fill='#d0d0d0')
draw.text((20,735), 'Visual aid only. Pixel validation uses original full-resolution files and an independent oracle.', fill='#d0d0d0')
output=manifest.parent/'r4-pixel-comparison.png'
sheet.save(output)
print(output)
