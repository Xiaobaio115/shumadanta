"""Compare two original-size, colour-managed PNG exports to a frozen photo-space trace."""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

run = Path(sys.argv[2])
spec = json.loads((run / 'protocol.json').read_text('utf-8-sig'))
view = spec['referenceView']
contours = json.loads((run / 'contours.json').read_text())
with Image.open(run / 'neutral.png') as image:
    neutral = image.convert('RGBA')
with Image.open(run / 'edited.png') as image:
    assert image.size == neutral.size == (3088, 2316)
    edited = image.convert('RGBA')
w, h = neutral.size

def original(points):
    return [(round((w-1)*x), round((h-1)*y)) for x, y in points]

def traced(points):
    return original([((view['cropX'] + x/view['magnification'])/view['width'],
                      (view['cropY'] + y/view['magnification'])/view['height']) for x, y in points])

def mask(points):
    image = Image.new('L', (w,h))
    ImageDraw.Draw(image).polygon(points, fill=255)
    return image

truth = np.asarray(mask(traced(spec['reference']))) > 0
before, after = np.asarray(neutral), np.asarray(edited)
changed = np.any(before[:,:,:3] != after[:,:,:3], axis=-1)
metrics = {'width':w, 'height':h, 'alphaChanged':int(np.count_nonzero(before[:,:,3] != after[:,:,3]))}
manual = mask(original(contours['manual']))
for name, points in contours.items():
    area = np.asarray(mask(original(points))) > 0
    metrics[name+'IoU'] = np.count_nonzero(truth & area)/np.count_nonzero(truth | area)
inside = np.asarray(manual.filter(ImageFilter.MinFilter(5))) > 0
outside = np.asarray(manual.filter(ImageFilter.MaxFilter(5))) == 0
metrics['changedInside'] = int((changed & inside).sum())
metrics['changedOutside2pxMargin'] = int((changed & outside).sum())
metrics['protected'] = {}
visual = neutral.convert('RGB')
draw = ImageDraw.Draw(visual)
for label, (x0,y0,x1,y1) in spec['protectedRegions'].items():
    (l,t),(r,b) = traced([(x0,y0),(x1,y1)])
    region = np.s_[t:b+1, l:r+1]
    metrics['protected'][label] = {'pixels':(r-l+1)*(b-t+1), 'changed':int(changed[region].sum()),
                                  'selected':int(np.count_nonzero(np.asarray(manual)[region]))}
    draw.rectangle((l,t,r,b), outline='#58d9ff', width=2)
for points, color in [(original(contours['rough']), '#ff9a20'), (traced(spec['reference']), '#7aff49'),
                      (original(contours['manual']), '#f14ace')]:
    draw.line(points+[points[0]], fill=color, width=2)
(l,t),(r,b) = traced([(0,0),(444,384)])
visual.crop((l,t,r,b)).save(run/'lens-comparison.png')
(run/'pixel-results.json').write_text(json.dumps(metrics,indent=2)+'\n')
assert metrics['fittedIoU'] >= spec['criteria']['minimumIoU'] and metrics['fittedIoU'] > metrics['roughIoU'], metrics
assert metrics['manualIoU'] >= spec['criteria']['minimumIoU'], metrics
assert metrics['changedInside'] > 0 and metrics['changedOutside2pxMargin'] == metrics['alphaChanged'] == 0, metrics
assert all(p['selected']==spec['criteria']['protectedSelectedPixels'] and p['changed']==0 for p in metrics['protected'].values()), metrics
print(json.dumps(metrics))
