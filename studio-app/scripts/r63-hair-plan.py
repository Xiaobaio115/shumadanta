"""Plan a source-traced repair on a single portrait. No reference disks used here."""
import json, sys
from pathlib import Path
import numpy as np
from PIL import Image
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/'worker'))
from studio_worker.masks import BrushMask
from studio_worker.imaging import srgb_to_linear, linear_to_srgb
out=root/'verification/r63-hair'
old=root/'.run/r59-hair-repair-ui-566f4a95-af7b-4d99-a2c8-3f8dfd7eb395'
parent='verification/r58-hair-repair/candidate-03-strokes.json'
plan=json.loads((root/parent).read_text(encoding='utf8'))
ops=plan['operations']
assert len(ops)==9

def draw(mode,r,hardness,opacity,points):
    assert all(y+r<730 for x,y in points)
    ops.append(dict(mode=mode,radiusPixels=r,hardness=hardness,opacity=opacity,points=points))

# Clear the wedge, then follow the collar edge and neck up to the ear.
draw('ERASE',14,.85,1,[(330,697),(342,704),(359,701),(378,694),(376,679),(365,653)])
draw('ERASE',6,.7,1,[(342,718),(346,718),(357,714),(374,708),(388,704),(399,700),(396,690),(390,675),(382,655),(375,637),(367,621),(360,612),(352,608),(337,605)])
draw('ERASE',3,.6,1,[(390,707),(405,702),(402,694),(398,683),(390,665),(382,645),(374,626),(368,616),(361,608),(354,605)])
draw('ERASE',3,.75,1,[(342,724),(344,722),(352,718),(369,712),(387,707),(404,702)])
draw('ERASE',13,.15,.8,[(322,708),(334,711),(345,706),(361,700)])
draw('ERASE',7,.25,.7,[(333,715),(342,715),(355,710)])
# Thin the angular crown outline and keep the brighter strands visible in the source.
draw('ERASE',10,.2,.65,[(355,229),(379,215),(404,205),(425,198),(449,190),(462,187),(471,187),(485,192),(526,201),(546,210),(566,223)])
draw('ERASE',5,.35,.7,[(464,191),(471,192),(485,196),(501,199),(519,204)])
draw('ADD',3,.25,.8,[(388,224),(404,216),(423,210),(443,203),(456,198),(466,194)])
draw('ADD',3,.3,.7,[(433,216),(449,212),(464,208),(480,206),(493,207),(505,210),(523,214)])
draw('ADD',2,.2,.6,[(333,258),(350,245),(361,234),(367,231)])
draw('ADD',2,.25,.6,[(500,211),(514,211),(527,213),(537,212)])
plan={k:plan[k] for k in ('sourceTrace','repairRegionXYXY','operations')}
plan.update(parentPlan=parent,description='Single image manual repair, local coordinates in native 810x820 head crop. Additional strokes from visible neck, collar and crown. Not a general-purpose algorithm.')
(out/'strokes.json').write_text(json.dumps(plan,indent=1)+'\n',encoding='utf8')
box=(1370,2080,2180,2900)
def load(name):
    with Image.open(old/name) as im: return np.asarray(im.crop(box)).astype('float32')/255
base=load('baseline.png'); previous=load('repaired.png')
strokes=[dict(mode=o['mode'],opacity=o['opacity'],hardness=o['hardness'],radius=o['radiusPixels']/4024,points=[[(1370+x)/4024,(2080+y)/6024] for x,y in o['points']]) for o in ops[9:]]
alpha=BrushMask({'inverted':False,'strokes':strokes},4024,6024).weights(4024,6024,2080,2900,left=1370,right=2180,seed=previous[:,:,3].copy())
assert np.array_equal(alpha[730:],previous[730:,:,3])
def blend(a,bg):
    a=a[:,:,None]
    return np.rint(linear_to_srgb(srgb_to_linear(base[:,:,:3])*a+srgb_to_linear(np.array(bg/255,dtype='float32'))*(1-a))*255).clip(0,255).astype('uint8')
for bg in [0,128,255]:
    imgs=[np.rint(base[:,:,:3]*255).astype('uint8'),blend(previous[:,:,3],bg),blend(alpha,bg)]
    Image.fromarray(np.hstack([i[128:774,208:665] for i in imgs])).save(out/f'simulation-{bg}.png')

