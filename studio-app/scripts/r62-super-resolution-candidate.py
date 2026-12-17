"""R62 single frozen OFFLINE luminance-residual candidate; no worker/model imports."""
import numpy as np
import cv2
from PIL import Image

CANDIDATE_ID='SR_LUMA_CONFIDENCE_BLEND_EXPERIMENT_1'
PARAMS={'guideGaussianSigma':1.0,'guideGaussianKernel':7,'tensorWindow':7,'coherenceLow':0.25,'coherenceHigh':0.75,'gradientLow':1.0,'gradientHigh':4.0,'minimumResidualWeight':0.08,'alphaOpaqueRadius':16,'lumaWeights':[0.299,0.587,0.114],'border':'REFLECT_101'}

def luminance(rgb):
    return rgb[...,0]*.299+rgb[...,1]*.587+rgb[...,2]*.114

def smoothstep(a,lo,hi):
    t=np.clip((a-lo)/(hi-lo),0,1);return t*t*(3-2*t)

def apply(source,model,bicubic,enabled=True):
    if not enabled:return model.copy(),None,{'enabled':False}
    if source.mode not in ('RGB','RGBA') or model.mode!=source.mode or bicubic.mode!=source.mode:
        raise ValueError('RGB/RGBA mode mismatch')
    if model.size!=(source.width*2,source.height*2) or bicubic.size!=model.size:
        raise ValueError('Expected matching exact 2x sizes')
    cv2.setNumThreads(2)
    src=np.asarray(source).astype(np.float32); m=np.asarray(model); b=np.asarray(bicubic)
    y=luminance(src[...,:3])
    guide=cv2.GaussianBlur(y,(7,7),1.0,borderType=cv2.BORDER_REFLECT_101)
    gx=cv2.Sobel(guide,cv2.CV_32F,1,0,ksize=3,scale=1/8,borderType=cv2.BORDER_REFLECT_101)
    gy=cv2.Sobel(guide,cv2.CV_32F,0,1,ksize=3,scale=1/8,borderType=cv2.BORDER_REFLECT_101)
    def avg(a):return cv2.boxFilter(a,-1,(7,7),normalize=True,borderType=cv2.BORDER_REFLECT_101)
    xx,yy,xy=avg(gx*gx),avg(gy*gy),avg(gx*gy)
    energy=xx+yy;coherence=np.sqrt((xx-yy)**2+4*xy*xy)/(energy+1e-6)
    confidence=smoothstep(coherence,.25,.75)*smoothstep(np.sqrt(energy),1.,4.)
    w=cv2.resize(.08+.92*confidence,model.size,interpolation=cv2.INTER_LINEAR)
    safe=None
    if source.mode=='RGBA':
        safe=cv2.erode((src[...,3]==255).astype(np.uint8),np.ones((33,33),np.uint8),borderType=cv2.BORDER_REPLICATE)
        safe=cv2.resize(safe,model.size,interpolation=cv2.INTER_NEAREST).astype(bool)
        safe &= m[...,3]==255
        w[~safe]=1.0  # Preserve existing safe-edge/model output exactly; no postfilter at alpha boundaries.
    ym=luminance(m[...,:3].astype(np.float32));yb=luminance(b[...,:3].astype(np.float32))
    delta=(1-w)*(yb-ym)
    raw=m[...,:3].astype(np.float32)+delta[...,None]
    clip_count=int(np.count_nonzero((raw<0)|(raw>255)))
    rgb=np.clip(np.rint(raw),0,255).astype(np.uint8)
    if safe is not None:
        rgb[~safe]=m[...,:3][~safe];rgb[m[...,3]==0]=0
        result=Image.fromarray(np.dstack((rgb,m[...,3])),'RGBA')
    else:result=Image.fromarray(rgb,'RGB')
    result.info=dict(model.info)
    return result,w,{'enabled':True,'clippedRGBComponents':clip_count,'weightMin':float(w.min()),'weightMean':float(w.mean()),'weightMax':float(w.max()),'protectedAlphaBoundaryPixels':int(np.count_nonzero(~safe)) if safe is not None else 0}
