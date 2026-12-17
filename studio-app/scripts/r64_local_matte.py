"""Experimental local alpha refinement for a brushed boundary, in native pixels."""
import cv2
import numpy as np


def blur(a, sigma):
    return cv2.GaussianBlur(a,(0,0),sigma,borderType=cv2.BORDER_REFLECT_101)


def ramp(x, start, end):
    v=np.clip((x-start)/(end-start),0,1)
    return v*v*(3-2*v)


def refine(rgb, alpha, selection, width=14):
    """8-bit RGB, straight alpha and 8-bit local tool coverage. Returns alpha only."""
    if rgb.dtype != np.uint8 or rgb.shape != (*alpha.shape,3) or alpha.ndim!=2 or alpha.dtype!=np.uint8 or selection.shape!=alpha.shape or selection.dtype!=np.uint8:
        raise ValueError('Expected matching 8-bit source and planes')
    if not 4<=width<=32: raise ValueError('Unsupported native band width')
    inside=(alpha>=128).astype(np.uint8)
    if not inside.any() or inside.all() or not selection.any(): return alpha.copy()
    dist=cv2.distanceTransform(inside,cv2.DIST_L2,5)-cv2.distanceTransform(1-inside,cv2.DIST_L2,5)
    # Average evidence on each side of the selected boundary, avoiding the
    # discontinuities produced by tracing individual pixel normals.
    guide=blur(rgb.astype(np.float32),.85)
    def mean(a,w):
        z=blur(w,width*.63)
        return blur(a*w[:,:,None],width*.63)/np.maximum(z[:,:,None],1e-6),z
    outer=ramp(-dist,width*.52,width*.88)
    inner=ramp(dist,width*.5,width*.85)
    bg,z1=mean(guide,outer)
    fg,z2=mean(guide,inner)
    def norm(a):return np.sqrt(np.mean(a*a,axis=2))
    delta=norm(guide-bg)
    sigma=blur(norm(guide-blur(guide,2.4))*outer,width*.63)/np.maximum(z1,1e-6)
    contrast=norm(fg-bg)
    # Smooth bias toward the brush inside the matte. Preserve strong source
    # features that touch the subject. Eliminate detached flecks outside.
    base=1.2+1.25*sigma+.18*np.maximum(0,-dist)
    span=np.maximum(4.,contrast*.82)
    strength=np.clip((delta-base)/span,0,1)
    confidence=ramp(contrast,base,base*3.2)*ramp(np.minimum(z1,z2),.001,.04)
    # A hole inside a lock must not be interpreted as distant background.
    # Propagate valid strand evidence inward by geodesic reconstruction, with
    # every path constrained to move from exterior to interior.
    part=np.clip((delta-base)/np.maximum(3.,span),0,1)
    for _ in range(width//2):
        nxt=part.copy()
        for axis in (0,1):
            for offset in (-1,1):
                near=np.roll(dist,offset,axis=axis)
                evidence=np.roll(part,offset,axis=axis)
                if axis==0: evidence[0 if offset>0 else -1,:]=0
                else: evidence[:,0 if offset>0 else -1]=0
                np.maximum(nxt,np.where(near<dist-.45,evidence,0),out=nxt)
        part=nxt
    proposed=np.maximum.reduce([ramp(dist,1,width*.72),strength,part*ramp(dist,-2,1)])
    # Use a small grayscale closing to connect adjacent pixels at flyaway roots.
    kernel=cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(5,5))
    filled=cv2.morphologyEx(proposed,cv2.MORPH_CLOSE,kernel)
    proposed=np.maximum(proposed,filled*ramp(dist,-3,2))
    # Connected-component reconstruction only accepts protrusions supported
    # by the local interior, not isolated high-contrast background features.
    _,ids=cv2.connectedComponents(np.uint8(proposed>.18))
    connected=np.zeros(ids.max()+1,bool);connected[ids[dist>width*.52]]=True;connected[0]=False
    proposed*=cv2.dilate(connected[ids].astype(np.float32),np.ones((3,3),np.uint8))
    # When the signal is indistinguishable from the background, retain a
    # gradual transition. Confidence is spatially consistent along the edge.
    proposed=blur(proposed,.7)
    confidence=blur(confidence,1.7)
    old=alpha.astype(np.float32)/255
    edge=1-ramp(np.abs(dist),width*.5,width)
    weight=selection.astype(np.float32)/255*edge*confidence
    return np.rint(255*(old+(proposed-old)*weight)).clip(0,255).astype(np.uint8)
