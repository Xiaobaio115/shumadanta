"""Supplement R65 line-center tests with frozen legacy median and off-line error."""
import json
import runpy
import time
from pathlib import Path

S = Path(__file__).resolve().parent
base = runpy.run_path(str(S/'r65-denoise-test.py'))
np, Image, digest = (base[k] for k in ('np','Image','digest'))
out = base['OUT']
main = json.loads((out/'results.json').read_text('utf8'))
assert all(digest(S.parent/k)==v for k,v in main['hashes'].items())
r64 = runpy.run_path(str(S/'r64-denoise-cpu.py'))['denoise']
start = time.perf_counter()
rows, panels = [], []
x = np.arange(16,241)
for row in main['angles']:
    angle = row['degrees']
    y = 128 + np.rint((x-128)*np.tan(np.deg2rad(angle))).astype(int)
    src = np.full((257,257,3),128,np.uint8)
    src[y,x] = 160
    legacy = base['creative'].apply_detail(Image.fromarray(src),{'denoise':.35})
    scores = {}
    for method,arr in [('Input',src),('Legacy',np.asarray(legacy)),('R64',r64(src)),('R65',base['filter65'](src))]:
        v = arr[...,0].astype(float)
        gain = (v[y[12:-12],x[12:-12]].mean()-128)/32
        # Eight vertical neighbors per measured center, excluding endpoints.
        neighbors = v[y[None,12:-12]+np.array([-4,-3,-2,-1,1,2,3,4])[:,None],x[None,12:-12]]-128
        if method in ('R64','R65'):
            ref = row[method.lower()][0]
            assert gain==ref['centerGain'] and np.count_nonzero(v!=src[...,0])==ref['changedPixels']
        scores[method] = dict(centerGain=float(gain),neighborChanged=int(np.count_nonzero(neighbors)),
            neighborRMSE=float(np.sqrt(np.mean(neighbors**2))),neighborMaxAbs=float(np.max(np.abs(neighbors))))
        if angle in (22.5,30):
            crop = v[113:144,104:153]
            for label,pixels in [('level x6',32+6*(crop-128)),('error x24',128+24*(crop-src[113:144,104:153,0]))]:
                im = Image.fromarray(np.clip(pixels,0,255).astype('uint8')).resize((294,186),Image.Resampling.NEAREST)
                panels.append((f'{angle} deg   {method}   {label}   {100*gain:.2f}%',im.convert('RGB')))
    print(angle, [(k,round(v['centerGain'],4),v['neighborChanged'],round(v['neighborRMSE'],3),v['neighborMaxAbs']) for k,v in scores.items()])
    rows.append(dict(degrees=angle,scores=scores))
ordered = [panels[j+i] for j in (0,8) for i in (0,2,4,6,1,3,5,7)]
base['sheet']('lines.png',ordered,columns=4)
report = dict(angles=rows,seconds=time.perf_counter()-start,sha256={p.name:digest(p) for p in [Path(__file__),out/'lines.png']})
(out/'lines.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf8')
