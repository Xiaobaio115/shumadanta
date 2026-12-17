"""Independent full-size paired-control oracle. Does not import worker code.
Reads exported zero-geometry baseline to avoid duplicating RAW/color decoding.
Valid for an acceptance recipe with paired targets only and unchanged framing.
"""
import sys,json,math
from pathlib import Path
import numpy as np
from PIL import Image,ImageOps,ImageDraw

def points_for(target,w,h):
    if not target['enabled'] or target['amount']==0:return []
    result=[];short=min(w,h)
    for i in range(0,len(target['anchors']),2):
        a,b=target['anchors'][i:i+2]
        vx,vy=(b[0]-a[0])*(w-1),(b[1]-a[1])*(h-1)
        length=math.hypot(vx,vy)
        if not length:continue
        chin=target['feature']=='CHIN_LENGTH'
        support=max(short*.006,min(short*.25,length*(.22 if chin else .45)))
        amount=min(length*(.035 if chin else .08),support/4)*target['amount']
        for k in ([1] if chin else [0,1]):
            delta=amount*(1 if k else -1)
            result.append((target['anchors'][i+k][0]*(w-1),target['anchors'][i+k][1]*(h-1),vx/length*delta,vy/length*delta,support))
    return result

def apply(source,point):
    h,w=source.shape[:2];x,y,dx,dy,r=point;cx,cy=x+dx,y+dy
    xlo=max(0,math.floor(cx-r));xhi=min(w,math.ceil(cx+r)+1)
    ylo=max(0,math.floor(cy-r));yhi=min(h,math.ceil(cy+r)+1)
    if xhi<=xlo or yhi<=ylo:return source
    yy,xx=np.mgrid[ylo:yhi,xlo:xhi];distance=np.hypot(xx-cx,yy-cy)/r
    inside=distance<1;weight=np.square(np.maximum(1-distance**2,0))
    u=np.clip(xx-dx*weight,0,w-1);v=np.clip(yy-dy*weight,0,h-1)
    inside&=(u!=xx)|(v!=yy)
    iy,ix=np.where(inside)
    if not len(ix):return source
    u=u[inside];v=v[inside];x0=np.floor(u).astype(int);y0=np.floor(v).astype(int);fx=u-x0;fy=v-y0
    out=np.zeros((len(u),3));alpha=np.zeros(len(u));rgba=source.shape[2]==4
    for ox,oy,factor in [(0,0,(1-fx)*(1-fy)),(1,0,fx*(1-fy)),(0,1,(1-fx)*fy),(1,1,fx*fy)]:
        pixels=source[np.minimum(y0+oy,h-1),np.minimum(x0+ox,w-1)].astype(float)/255
        a=pixels[:,3] if rgba else np.ones(len(u));alpha+=a*factor
        linear=np.where(pixels[:,:3]<=.04045,pixels[:,:3]/12.92,((pixels[:,:3]+.055)/1.055)**2.4)
        out+=linear*(a*factor)[:,None]
    if rgba:out=np.divide(out,alpha[:,None],out=np.zeros_like(out),where=alpha[:,None]>0)
    out=np.clip(out,0,1);encoded=np.rint(np.clip(np.where(out<=.0031308,out*12.92,1.055*out**(1/2.4)-.055),0,1)*255).astype(np.uint8)
    if rgba:
        encoded=np.column_stack([encoded,np.rint(np.clip(alpha,0,1)*255).astype(np.uint8)]);encoded[encoded[:,3]==0,:3]=0
    result=source.copy();result[ylo+iy,xlo+ix]=encoded;return result

def comparison(before,after,recipe,dest):
    points=[p for t in recipe['geometry']['targets'] for p in t['anchors']];w,h=before.size
    bounds=(max(0,int(min(p[0] for p in points)*w-w*.07)),max(0,int(min(p[1] for p in points)*h-h*.05)),min(w,int(max(p[0] for p in points)*w+w*.07)),min(h,int(max(p[1] for p in points)*h+h*.05)))
    panels=[before,after,before.crop(bounds),after.crop(bounds)];canvas=Image.new('RGB',(1000,1160),'#252525');d=ImageDraw.Draw(canvas)
    for i,im in enumerate(panels):
        cell=(i%2*500,i//2*580);thumb=ImageOps.contain(im.convert('RGB'),(480,540));canvas.paste(thumb,(cell[0]+(500-thumb.width)//2,cell[1]+30+(540-thumb.height)//2));d.text((cell[0]+10,cell[1]+10),['Baseline','Adjusted','Baseline detail','Adjusted detail'][i],fill='white')
    canvas.save(dest)

def main():
    baseline,recipe_path,result_path,prefix=sys.argv[1:];recipe=json.loads(Path(recipe_path).read_text('utf-8'))
    assert not recipe['geometry']['manualControlPoints'] and not recipe['localAdjustments'] and not recipe['overlays']
    assert recipe['background']['mode']=='KEEP' and recipe['framing']==dict(crop=dict(x=0,y=0,width=1,height=1),rotateQuarterTurns=0,flipX=False,flipY=False)
    before=Image.open(baseline);after=Image.open(result_path);assert before.size==after.size and before.mode==after.mode
    source=np.array(before);actual=np.array(after);expected=source.copy();h,w=source.shape[:2];points=[p for t in recipe['geometry']['targets'] for p in points_for(t,w,h)]
    support=np.zeros((h,w),bool)
    for p in points:
        expected=apply(expected,p);x,y,dx,dy,r=p;yy,xx=np.ogrid[:h,:w];support|=np.hypot(xx-(x+dx),yy-(y+dy))<r
    err=np.abs(actual.astype(int)-expected.astype(int));delta=np.abs(actual.astype(int)-source.astype(int));outside=delta[~support]
    stats=dict(width=w,height=h,targets=len(recipe['geometry']['targets']),activeTargets=sum(t['enabled'] and t['amount']!=0 for t in recipe['geometry']['targets']),controlPoints=len(points),maxOracleError=int(err.max()),meanOracleError=float(err.mean()),changedPixels=int(np.any(delta>0,axis=2).sum()),outsideSupportMax=int(outside.max()) if outside.size else 0,maxChannelDelta=int(delta.max()))
    assert stats['maxOracleError']<=1,stats
    assert stats['outsideSupportMax']==0 and stats['changedPixels']>0,stats
    # Wrong sign and omitted targets must not pass against the real output.
    wrong=source.copy()
    for p in points:wrong=apply(wrong,(p[0],p[1],-p[2],-p[3],p[4]))
    stats['wrongSignMaxError']=int(np.abs(actual.astype(int)-wrong.astype(int)).max());stats['omittedTargetsMaxError']=int(delta.max());assert stats['wrongSignMaxError']>1 and stats['omittedTargetsMaxError']>1
    comparison(before,after,recipe,prefix+'-comparison.jpg');Path(prefix+'-pixels.json').write_text(json.dumps(stats,indent=2)+'\n','utf-8');print(json.dumps(stats))
if __name__=='__main__':main()
