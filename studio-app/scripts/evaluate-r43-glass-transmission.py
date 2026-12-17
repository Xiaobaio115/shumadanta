"""Compare manual glass silhouette with an estimated neutral-transmission matte on that silhouette."""
from pathlib import Path
import hashlib
import json
import sys
import uuid

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageOps

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / '.run/r43-glass-photo-ccd0f589-d7c5-4e22-a943-0d99d1e56e64'
SHAPE = [(146,111),(148,83),(154,57),(166,41),(184,31),(204,27),(228,27),(252,31),
         (272,40),(285,52),(295,69),(303,94),(307,120),(306,148),(299,177),(285,207),
         (268,224),(247,249),(237,273),(234,347),(236,380),(241,396),(251,403),
         (276,411),(293,420),(295,430),(288,436),(262,442),(225,446),(184,446),
         (151,442),(137,437),(136,430),(143,422),(169,414),(191,403),(199,390),
         (205,372),(208,278),(204,255),(195,237),(179,219),(166,196),(153,164),(147,139)]
REGIONS = {'clear':(161,113,179,148),'highlight':(204,111,214,140),'stem':(218,308,226,336)}


def linear(c):
    return np.where(c<=.04045,c/12.92,((c+.055)/1.055)**2.4)


def display(c):
    c=np.clip(c,0,1)
    return Image.fromarray(np.uint8(np.round(255*np.where(c<=.0031308,12.92*c,1.055*c**(1/2.4)-.055))))


def estimate(image, mask):
    # Each pair of short background strips surrounds the glass on the same row.
    observed=linear(np.asarray(image,dtype=float)/255)
    height,width=observed.shape[:2]
    background=observed.copy()
    for y in range(height):
        row=np.flatnonzero(mask[y]);
        if not len(row):continue
        l,r=row[0],row[-1]; lw=max(0,l-16); rw=min(width,r+17)
        assert l-lw>=5 and rw-r>=6
        xl=(l+lw-5)/2; xr=(r+rw+4)/2
        left=np.median(observed[y,lw:l-3],axis=0);right=np.median(observed[y,r+4:rw],axis=0)
        t=np.clip((row-xl)/(xr-xl),0,1)[:,None];background[y,row]=left*(1-t)+right*t
    # Smallest physically valid opacity for an unknown RGB foreground on the estimated backing.
    diff=observed-background
    opacity=np.max(np.where(diff>=0,diff/np.maximum(1-background,1.e-5),-diff/np.maximum(background,1.e-5)),axis=2).clip(0,1)*mask
    premul=np.clip(observed-(1-opacity[:,:,None])*background,0,opacity[:,:,None])*mask[:,:,None]
    return opacity,premul,background,observed


if __name__ == '__main__':
    file=BASE/'source.jpg';assert hashlib.sha256(file.read_bytes()).hexdigest()=='ed46a4b28854925114392fd754cac643f8eef646587722a1bf27d481a5d6c350'
    work=ImageOps.exif_transpose(Image.open(file)).convert('RGB').resize((640,480),Image.Resampling.LANCZOS)
    m=Image.new('L',work.size);ImageDraw.Draw(m).polygon(SHAPE,fill=255);mask=np.asarray(m)>0
    # Synthetic alpha truth, before applying the method to the photograph.
    w,h=128,96; b=np.zeros((h,w,3))+np.array([.28,.41,.55]);truth=np.zeros((h,w));truth[18:76,30:92]=np.linspace(.05,.95,62);capture=display(truth[:,:,None]+(1-truth[:,:,None])*b)
    control,_,_,_=estimate(capture,truth>0);mae=float(np.abs(control-truth)[truth>0].mean());assert mae<.01
    a,fg,b,obs=estimate(work,mask)
    run=ROOT/'.run'/('r43-glass-candidate-'+str(uuid.uuid4()));run.mkdir()
    sheet=Image.new('RGB',(1280,960));metrics={'controlWhiteReflectionAlphaMAE':mae,'regions':{},'nativeResolution':False,'sourceHasGroundTruthAlpha':False}
    for key,(x,y,r,bt) in REGIONS.items():metrics['regions'][key]=float(a[y:bt,x:r].mean())
    for col,color in enumerate([[.90,.90,.90],[.125,.267,.408]]):
        bg=linear(np.array(color));before=display(obs*mask[:,:,None]+bg*(1-mask[:,:,None]));after=display(fg+bg*(1-a[:,:,None]));sheet.paste(before,(col*640,0));sheet.paste(after,(col*640,480))
    sheet.save(run/'comparison.png');sheet.thumbnail((840,630));sheet.save(run/'overview.png');Image.fromarray(np.uint8(np.round(255*a))).save(run/'alpha.png');display(b).save(run/'estimated-background.png')
    (run/'report.json').write_text(json.dumps(metrics,indent=2),'utf8');print(run);print(metrics)
