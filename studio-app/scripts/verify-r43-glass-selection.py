"""Compare two existing production mask paths on one calibrated-coordinate glass scene."""
from pathlib import Path
import hashlib
import json
import sys
import uuid

import numpy as np
from PIL import Image, ImageOps, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'worker'))
from studio_worker.object_refine import MAX_EDGE, refine_polygon
from studio_worker.segment import alpha_table
from studio_worker.errors import WorkerError

SOURCE = ROOT / '.run/r43-glass-photo-ccd0f589-d7c5-4e22-a943-0d99d1e56e64/source.jpg'
SHA = 'ed46a4b28854925114392fd754cac643f8eef646587722a1bf27d481a5d6c350'
# Coordinates drawn on the original at a 640x480 fit, before evaluating either mask.
ROUGH = [(124,82),(150,21),(215,8),(286,26),(318,65),(324,147),(296,202),(259,247),
         (247,276),(248,365),(260,389),(307,414),(314,447),(265,456),(140,455),
         (124,438),(121,416),(176,392),(186,372),(194,271),(174,234),(140,196),(126,150)]
REGIONS = {'left_bowl_clear':(161,113,179,148), 'left_bowl_highlight':(204,111,214,140),
           'left_stem':(218,308,226,336),'right_glass':(415,152,435,178),'outside':(67,118,95,151)}

if __name__ == '__main__':
    assert hashlib.sha256(SOURCE.read_bytes()).hexdigest()==SHA
    run=ROOT/'.run'/('r43-glass-review-'+str(uuid.uuid4()))
    run.mkdir()
    image=ImageOps.exif_transpose(Image.open(SOURCE)).convert('RGB')
    source=image.resize((640,480), Image.Resampling.LANCZOS)
    report={'sourceSha256':SHA,'dimensions':image.size,'sourceLicenseRecord':str(SOURCE.parent/'attribution.json'),
            'rough':ROUGH,'regions':REGIONS,'groundTruthAlpha':False,'results':{}}
    sheet=Image.new('RGB',(1280,480*3),(35,39,45))
    for row,name in enumerate(['source','object','subject']):
        if name=='source':
            sheet.paste(source,(0,0));sheet.paste(source,(640,0));continue
        try:
            if name=='object':
                work=ImageOps.contain(image,(MAX_EDGE,MAX_EDGE),Image.Resampling.LANCZOS)
                points,area=refine_polygon(np.asarray(work),[(x/640,y/480) for x,y in ROUGH]);mask=Image.new('L',(640,480))
                ImageDraw.Draw(mask).polygon([(round(x*639),round(y*479)) for x,y in points],fill=255)
            else:
                table=alpha_table(SHA,image);mask=Image.fromarray(table).resize((640,480),Image.Resampling.BILINEAR)
        except WorkerError as err:
            report['results'][name]={'error':str(err)};continue
        values=np.asarray(mask);stats={}
        for key,(x,y,r,b) in REGIONS.items():
            roi=values[y:b,x:r];stats[key]={'opaqueFraction':float(np.mean(roi>=250)), 'transparentFraction':float(np.mean(roi<=5)),'mean':float(roi.mean())}
        report['results'][name]={'regions':stats,'coverage':float(np.mean(values>=128))}
        mask.save(run/(name+'-alpha.png'))
        for i,color in enumerate(['#e6e6e6','#204468']):
            composite=Image.new('RGB',source.size,color);composite.paste(source,mask=mask);sheet.paste(composite,(640*i,480*row))
    sheet.save(run/'backgrounds.png');sheet.thumbnail((800,900));sheet.save(run/'overview.png')
    report['scope']='CPU object selection and default portrait subject segmentation on left glass. New-background images are diagnostic composites.'
    (run/'report.json').write_text(json.dumps(report,indent=2),'utf8');print(run);print(report['results'])
