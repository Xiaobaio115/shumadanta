from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parent))
import numpy as np
import pytest
from PIL import Image
from detail_quality_metrics import metrics,regions,signal_gate,degrade,LUMA

@pytest.mark.parametrize("size",[(1,1),(3,1),(1,5),(7,13)])
def test_constant_error_and_pair_count(size):
    a=Image.new("RGB",size,(20,20,20));b=Image.new("RGB",size,(30,30,30));r=metrics(a,b,rows=2)
    assert r["rgbRmse"]==pytest.approx(10);assert r["lumaRmse"]==pytest.approx(10)
    assert r["lumaGradientErrorMae"]==0
    assert r["gradientPairs"]==size[1]*(size[0]-1)+(size[1]-1)*size[0]

@pytest.mark.parametrize("mode",["RGB","RGBA"])
@pytest.mark.parametrize("rows",[1,3,256])
def test_strip_metrics_equal_independent_full_array_oracle(mode,rows):
    rng=np.random.default_rng(42);n=4 if mode=="RGBA" else 3
    a=rng.integers(0,256,(17,11,n),dtype=np.uint8);b=rng.integers(0,256,a.shape,dtype=np.uint8)
    result=metrics(Image.fromarray(a),Image.fromarray(b),rows)
    d=b[...,:3].astype(float)-a[...,:3];y=d@LUMA
    expected=(np.abs(np.diff(y,axis=0)).sum()+np.abs(np.diff(y,axis=1)).sum())/(16*11+17*10)
    assert result["lumaGradientErrorMae"]==pytest.approx(expected)
    assert result["lumaRmse"]==pytest.approx(np.sqrt((y*y).mean()))
    assert result["rgbRmse"]==pytest.approx(np.sqrt((d*d).mean()))
    assert result["alphaChangedPixels"]==(int(np.count_nonzero(a[...,3]!=b[...,3])) if n==4 else 0)

def test_regions_are_all_frozen_grid_positions():
    r=regions(6000,4000)
    assert len(r)==9 and r[0]=={"id":"r1c1","box":[1072,672,1328,928]}
    assert r[-1]["box"]==[4672,3072,4928,3328]
    assert all(0<=v for x in regions(256,256) for v in x["box"])

@pytest.mark.parametrize("kind",["luma12","jpeg12x30"])
def test_degradation_deterministic_same_grid_and_input_unchanged(kind):
    rng=np.random.default_rng(11);a=Image.fromarray(rng.integers(0,256,(33,31,3),dtype=np.uint8));a.info["icc_profile"]=b"profile";before=a.tobytes()
    spec={"id":kind,"seed":431201,"sigmaCodeValues":12,"quality":[12,30],"subsampling":2}
    b=degrade(a,spec);c=degrade(a,spec)
    assert b.tobytes()==c.tobytes() and a.tobytes()==before and b.size==a.size and b.info["icc_profile"]==b"profile"
    assert b.tobytes()!=before

def test_signal_requires_both_conditions_per_cell():
    base={"lumaRmse":10,"lumaGradientErrorMae":10}
    assert signal_gate(base,{"lumaRmse":9,"lumaGradientErrorMae":10})
    assert not signal_gate(base,{"lumaRmse":9.01,"lumaGradientErrorMae":8})
    assert not signal_gate(base,{"lumaRmse":8,"lumaGradientErrorMae":10.01})

def test_grayscale_luma_noise_is_shared_and_no_colour_cast():
    a=Image.new("RGB",(64,64),(128,128,128));b=np.asarray(degrade(a,{"id":"luma12","seed":431201,"sigmaCodeValues":12}))
    assert np.array_equal(b[...,0],b[...,1]) and np.array_equal(b[...,1],b[...,2])
    assert abs(float(b[...,0].std())-12)<1

def test_metrics_reject_mismatched_grid():
    with pytest.raises(ValueError):metrics(Image.new("RGB",(2,2)),Image.new("RGB",(2,3)))
