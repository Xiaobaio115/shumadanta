"""Independent synthetic backgrounds and exported-alpha assertion, no product imports."""
import json, sys, hashlib
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

if sys.argv[1] == '--check-alpha':
    with Image.open(sys.argv[2]) as image:
        assert image.mode == 'RGBA', image.mode
        a = np.asarray(image)[..., 3]
        assert int(a.min()) < 100 and int(a.max()) == 255
        assert int(np.sum((a > 0) & (a < 255))) > 500
        print(json.dumps({'minAlpha': int(a.min()), 'maxAlpha': int(a.max()), 'partialPixels': int(np.sum((a > 0) & (a < 255)))}))
else:
    folder=Path(sys.argv[1]); folder.mkdir(parents=True, exist_ok=True)
    x,y=np.meshgrid(np.arange(1400),np.arange(500))
    rgb=np.stack((60+170*x/1399,120+70*y/499,205-100*x/1399),axis=-1).astype(np.uint8)
    image=Image.fromarray(rgb);draw=ImageDraw.Draw(image)
    draw.ellipse((110,60,240,190),fill=(245,225,180));draw.polygon([(0,500),(0,350),(480,240),(800,460),(1400,280),(1400,500)],fill=(83,118,100));image.save(folder/'wide.jpg',quality=96)
    rgba=Image.new('RGBA',(500,900),(0,0,0,0));draw=ImageDraw.Draw(rgba)
    draw.rectangle((0,480,499,899),fill=(77,115,175,130));draw.ellipse((30,20,270,260),fill=(235,180,85,190));rgba.save(folder/'transparent.png')
    Image.new('RGB',(1200,700),(176,191,180)).save(folder/'imported.jpg',quality=95)
    Image.new('RGB',(800,600),(90,150,200)).save(folder/'delayed.png')
    print(json.dumps({p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in folder.iterdir() if p.suffix in ('.jpg','.png')}))
