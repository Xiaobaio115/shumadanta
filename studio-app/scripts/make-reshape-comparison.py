"""Produce a factual before/after/detail comparison from accepted R5 outputs."""
from pathlib import Path
import argparse, json
import numpy as np
from PIL import Image, ImageDraw, ImageFont
parser=argparse.ArgumentParser();parser.add_argument('report');args=parser.parse_args()
report=json.loads(Path(args.report).read_text(encoding='utf-8'));cases=report['reshape']['cases'];case=next(c for c in cases if c['name']=='r5-native-reshape')
a=Image.open(case['source']).convert('RGB');b=Image.open(case['path']).convert('RGB')
assert a.size==b.size
w,h=a.size
# The UI gesture is on the right side of the astronaut's face. Use same crop for both.
box=(int(w*.32),int(h*.18),int(w*.61),int(h*.47))
canvas=Image.new('RGB',(1080,810),'#17191d');d=ImageDraw.Draw(canvas)
font=ImageFont.truetype('C:/Windows/Fonts/arial.ttf',22)
d.text((24,16),'R5 manual reshape - saved PNG, original size unchanged',font=font,fill='#eeeeee')
for x,img,label in ((24,a,'Original'),(552,b,'Edited export')):
    whole=img.copy();whole.thumbnail((504,480));canvas.paste(whole,(x,62))
    d.text((x,550),label,font=font,fill='#eeeeee')
    detail=img.crop(box);detail.thumbnail((504,200));canvas.paste(detail,(x,590))
changed=int(np.count_nonzero(np.any(np.asarray(a)!=np.asarray(b),axis=2)))
d.text((24,782),f'Changed pixels: {changed} | detail crops use identical coordinates',font=ImageFont.truetype('C:/Windows/Fonts/arial.ttf',16),fill='#bbbbbb')
output=Path(case['path']).parent/'r5-pixel-comparison.png';canvas.save(output)
print(json.dumps({'path':str(output),'changedPixels':changed,'source':case['source'],'result':case['path']}))
