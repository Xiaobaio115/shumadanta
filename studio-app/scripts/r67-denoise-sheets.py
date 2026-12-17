"""Build compact lossless sprite sheets for a local, precomputed R67 comparison."""
import os
os.environ['OPENBLAS_NUM_THREADS']='1'
import hashlib,json,sys
from pathlib import Path
import numpy as np
from PIL import Image
from r67_denoise_preview import Preview, _alg
_alg['cv2'].setNumThreads(1)
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/'worker'))
from studio_worker.creative import apply_detail
out=root/'verification/r67-denoise'
proto=root/'verification/r61-denoise/protocol.json'
samples={s['id']:s for s in json.loads(proto.read_text('utf-8-sig'))['samples']}
levels=[0,10,20,35,50,65,80,90,100]
meta={'levels':levels,'width':256,'height':256,'rows':['worker','experimental'],'samples':[]}
def digest(p):
    with p.open('rb') as f: return hashlib.file_digest(f,'sha256').hexdigest()
for key,x,y,label in [('singer',3840,1536,'skin'),('singer',3328,1536,'hair'),('singer',3072,3328,'fabric'),('canon-pair-6400',2816,1792,'shadow')]:
    s=samples[key];p=root/s['neutral'];assert digest(p)==s['neutralSha256']
    with Image.open(p) as im:
        model=Preview(im,(x-128,y-128,x+128,y+128)); tile=im.crop((x-147,y-147,x+147,y+147))
    atlas=Image.new('RGB',(len(levels)*256,512)); hashes=[]
    for i,n in enumerate(levels):
        current=apply_detail(tile,{'denoise':n/100}).crop((19,19,275,275))
        new=model.render(n/100)
        assert np.array_equal(new,_alg['denoise'](np.asarray(tile),n/100,origin=(y-147,x-147))[19:275,19:275])
        if n==0: assert np.array_equal(current,new)
        atlas.paste(current,(i*256,0));atlas.paste(Image.fromarray(new),(i*256,256));hashes.append([hashlib.sha256(v).hexdigest() for v in (current.tobytes(),new.tobytes())])
    file=out/f'preview-{label}.png';atlas.save(file)
    with Image.open(file) as saved: assert np.array_equal(atlas,saved)
    meta['samples'].append(dict(id=label,source=key,sourceSha256=s['neutralSha256'],center=[x,y],file=file.name,sha256=digest(file),rgbHashes=hashes))
    print(label,file.stat().st_size,flush=True)
meta['inputs']={p.relative_to(root).as_posix():digest(p) for p in [Path(__file__).resolve(),root/'worker/studio_worker/creative.py',proto,*[root/'scripts'/n for n in ['r67-denoise-cpu.py','r65-denoise-cpu.py','r67_denoise_preview.py']]]}
(out/'sheets.json').write_text(json.dumps(meta,indent=2)+'\n','utf8')
