"""Independent photo-space checks for the cup, spoon and saucer selection."""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

# Approximate silhouette marked on the source before running the selection.
reference = [(76,203),(83,163),(98,126),(122,98),(152,79),(181,65),
             (198,44),(227,28),(256,19),(290,16),(322,21),(351,34),
             (377,53),(393,70),(409,67),(422,69),(425,79),(418,108),
             (439,130),(460,159),(474,196),(480,231),(474,264),
             (464,296),(444,327),(417,349),(388,368),(350,382),
             (306,389),(264,390),(220,384),(183,375),(150,359),
             (122,336),(101,307),(86,273),(79,240)]
source, run = Path(sys.argv[1]), Path(sys.argv[2])
with Image.open(source) as im:
    original = im.convert('RGBA')
with Image.open(run/'coffee-export.png') as im:
    output = im.convert('RGBA')
assert original.size == output.size == (600,400)
contours = json.loads((run/'contours.json').read_text())

def pixels(coords):
    mask = Image.new('L', original.size, 0)
    ImageDraw.Draw(mask).polygon(coords, fill=255)
    return mask

def coords(points):
    return [(round(x*(original.width-1)),round(y*(original.height-1))) for x,y in points]

mask = pixels(coords(contours['manual']))
a, b = np.array(original), np.array(output)
changed = np.any(a[:,:,:3] != b[:,:,:3], axis=-1)
inside = np.array(mask.filter(ImageFilter.MinFilter(5))) > 0
outside = np.array(mask.filter(ImageFilter.MaxFilter(5))) == 0
metrics = {'alphaChanged':int(np.count_nonzero(a[:,:,3] != b[:,:,3])),
           'changedInside':int((changed & inside).sum()), 'changedOutside2pxMargin':int((changed & outside).sum())}
truth = np.array(pixels(reference)) > 0
for name in ['rough', 'fitted']:
    area = np.array(pixels(coords(contours[name]))) > 0
    metrics[name+'IoU'] = float((truth & area).sum()/(truth | area).sum())
visual = original.convert('RGB')
draw = ImageDraw.Draw(visual)
for name, color in [('rough','#56daff'),('fitted','#fcdf4f')]:
    points = coords(contours[name]); draw.line(points+[points[0]],fill=color,width=2)
visual.save(run/'coffee-outline-comparison.png')
(run/'pixel-results.json').write_text(json.dumps(metrics,indent=2)+'\n')
assert metrics['changedInside'] > 20000 and metrics['changedOutside2pxMargin'] == metrics['alphaChanged'] == 0, metrics
print(json.dumps(metrics))
