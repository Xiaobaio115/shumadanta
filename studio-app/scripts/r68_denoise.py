"""Offline R68. Build once with r68-denoise-build.py. Never compile on an edit."""
import ctypes as ct
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event, Lock
import numpy as np

HALO = 11
LIB = Path(__file__).resolve().parents[1]/'verification/r68-denoise/r68.dll'
_Poll = ct.CFUNCTYPE(ct.c_int)
if not hasattr(ct,'windll') or ct.sizeof(ct.c_void_p)!=8 or not ct.windll.kernel32.IsProcessorFeaturePresent(40):
    raise ImportError('This offline binary requires Windows x64 with AVX2')
_dll = ct.CDLL(str(LIB))
_slider = _dll.r68_slider
_slider.argtypes = [ct.c_void_p]*3 + [ct.c_int,ct.c_int,ct.c_double]
_slider.restype = None
_kernel = _dll.r68
_kernel.argtypes = [ct.c_void_p, ct.c_void_p] + [ct.c_int]*10 + [ct.c_double, _Poll, ct.c_void_p]
_kernel.restype = ct.c_int


def denoise(a, amount=.35, *, origin=(0,0), tile=192, workers=4, cancel=None, offset=(0,0)):
    """Process a read-only HWC uint8 frame, returning a private output or raising
    InterruptedError. origin is global (y,x); offset shifts the tile grid only.
    Keep the input immutable until return. cancel is a threading.Event.
    """
    return _run(a,amount,origin,tile,workers,cancel,offset,False)


def _run(a,amount,origin,tile,workers,cancel,offset,cache):
    if not isinstance(a,np.ndarray) or a.dtype!=np.uint8 or a.ndim!=3 or a.shape[2] not in (3,4) or not a.size:
        raise ValueError('Expected nonempty RGB(A) uint8')
    if not 0<=amount<=1 or type(workers)!=int or not 1<=workers<=16 or type(tile)!=int or not 1<=tile<=512:
        raise ValueError('Invalid amount, worker count or tile size')
    if any(len(pair)!=2 or any(type(v)!=int for v in pair) for pair in (origin,offset)):
        raise ValueError('Expected integer origin/offset')
    if cancel is not None and not isinstance(cancel,Event):
        raise TypeError('Expected threading.Event')
    if cancel is not None and cancel.is_set():
        raise InterruptedError
    if not amount:
        out=a.copy()
        if cancel is not None and cancel.is_set():
            raise InterruptedError
        return out
    a=np.ascontiguousarray(a)
    h,w,c=a.shape
    pitch=w*c
    if pitch>2**31-1:
        raise ValueError('Image stride is too large')
    out=np.empty((h,w,2),dtype=np.float64) if cache else np.empty(a.shape,dtype=np.uint8)
    poll=_Poll(cancel.is_set) if cancel is not None else _Poll()
    oy,ox=origin
    dy,dx=offset[0]%tile,offset[1]%tile
    cols=(w+dx+tile-1)//tile
    rows=(h+dy+tile-1)//tile
    queue=iter(range(cols*rows))
    lock=Lock()
    def process():
        while True:
            with lock:
                index=next(queue,None)
            if index is None:
                return
            ty,tx=divmod(index,cols)
            x,y=tx*tile-dx,ty*tile-dy
            r,b=min(w,x+tile),min(h,y+tile)
            x,y=max(0,x),max(0,y)
            if cancel is not None and cancel.is_set():
                raise InterruptedError
            j,i=max(x-HALO,0),max(y-HALO,0)
            start=i*pitch+j*c
            status=_kernel(a.ctypes.data+start,None if cache else out.ctypes.data+start,pitch,c,
                           min(w,r+HALO)-j,min(h,b+HALO)-i,x-j,y-i,r-j,b-i,
                           (oy+i)%3,(ox+j)%3,amount,poll,
                           out.ctypes.data+16*(i*w+j) if cache else None)
            if status==1:
                raise InterruptedError
            if status==-2:
                raise MemoryError
            if status:
                raise ValueError('Invalid tile bounds')
    workers=min(workers,rows*cols)
    if workers==1:
        process()
    else:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures=[pool.submit(process) for _ in range(workers)]
            for f in futures:
                f.result()
    if cancel is not None and cancel.is_set():
        raise InterruptedError
    return out


class Preview:
    """One immutable preview frame with reusable correction fields. For native
    crops supply the expanded frame and trim the returned image to its core.
    """
    def __init__(self,a,*,origin=(0,0),workers=4,cancel=None):
        if not isinstance(a,np.ndarray) or a.ndim!=3 or max(a.shape[:2])>2048:
            raise ValueError('Preview limited to 2048 px per side')
        if cancel is not None and cancel.is_set():
            raise InterruptedError
        self._src=a.copy(order='C')
        self._fields=_run(self._src,1.,origin,192,workers,cancel,(0,0),True)
        self.nbytes=self._src.nbytes+self._fields.nbytes

    def render(self,amount,*,cancel=None):
        if not 0<=amount<=1:
            raise ValueError('Invalid amount')
        src=self._src
        dst=np.empty_like(src)
        h,w,c=src.shape
        for y in range(0,h,128):
            if cancel is not None and cancel.is_set():
                raise InterruptedError
            _slider(src.ctypes.data+y*w*c,dst.ctypes.data+y*w*c,self._fields.ctypes.data+y*w*16,
                    min(h-y,128)*w,c,amount)
        if cancel is not None and cancel.is_set():
            raise InterruptedError
        return dst
