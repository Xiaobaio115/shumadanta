"""Native crop preview for the offline R67 luma candidate. No production imports."""
from pathlib import Path
import runpy
import numpy as np

_alg = runpy.run_path(str(Path(__file__).with_name('r67-denoise-cpu.py')))
HALO = _alg['HALO']


class Preview:
    """One immutable RGB(A) region, replaced when source or viewport changes."""
    def __init__(self, image, box, *, offset=(0, 0), cancelled=lambda: False):
        if image.mode not in ('RGB', 'RGBA') or len(box) != 4 or not all(type(v) is int for v in box):
            raise ValueError('Use RGB or RGBA with integral crop bounds')
        x, y, r, b = box
        if not (0 <= x < r <= image.width and 0 <= y < b <= image.height):
            raise ValueError('Crop must be inside the source')
        if max(r-x,b-y) > 512:
            raise ValueError('Preview limited to 512 pixels per side')
        if cancelled():
            raise InterruptedError
        l, t = max(0, x-HALO), max(0, y-HALO)
        a = np.asarray(image.crop((l,t,min(image.width,r+HALO),min(image.height,b+HALO))))
        core = np.s_[y-t:b-t,x-l:r-l]
        self.source = a[core].copy()
        rgb = a[:,:,:3]
        lum = np.rint(256*(.2126*rgb[...,0]+.7152*rgb[...,1]+.0722*rgb[...,2]))/256
        if a.shape[2] == 4:
            transparent = (a[:,:,3] != 255).astype(np.uint8)
            lum[transparent != 0] = 0
        _, protect = _alg['_r65']['_gate'](lum)
        if cancelled():
            raise InterruptedError
        low, _, _ = _alg['_r65']['_estimate'](lum,(offset[1]+t,offset[0]+l))
        if cancelled():
            raise InterruptedError
        flat = _alg['_sum'](lum,7)/49 - lum
        residual, repair = _alg['_impulses'](lum)
        self.base = (flat + protect*(low-flat))[core].copy()
        self.guard = (1-.85*_alg['_guard'](lum))[core].copy()
        if a.shape[2] == 4:
            cv = _alg['cv2']
            locked = cv.dilate(transparent, np.ones((2*HALO+1,)*2,np.uint8), borderType=cv.BORDER_REPLICATE)[core] != 0
            self.base[locked] = 0
            repair[core][locked] = False
        self.where = np.nonzero(repair[core])
        self.residual = residual[core][self.where]
        self.lo = -self.source[:,:,:3].min(axis=2).astype(np.int16)
        self.hi = 255-self.source[:,:,:3].max(axis=2).astype(np.int16)
        if cancelled():
            raise InterruptedError

    def render(self, amount):
        if not 0 <= amount <= 1:
            raise ValueError('Invalid amount')
        out = self.source.copy()
        if amount:
            # Preserve operation order around half-integer ties. Pulse correction saturates at 0.5.
            delta = amount*self.base*self.guard
            delta[self.where] = -min(2*amount,1.)*self.residual
            inc = np.clip(np.rint(delta).astype(np.int16),self.lo,self.hi)
            out[:,:,:3] = self.source[:,:,:3]+inc[:,:,None]
        return out

    def size_bytes(self):
        return sum(x.nbytes for x in (*self.where,self.source,self.base,self.guard,self.residual,self.lo,self.hi))
