"""Read-only follow-up of frozen 512/1024 MODNet candidates. No new inference."""
import hashlib, json, sys, uuid
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw
ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / '.run' / ('r43-matting-review-' + str(uuid.uuid4()))
OUT.mkdir()
def sha(p):
    with p.open('rb') as f: return hashlib.file_digest(f, 'sha256').hexdigest()
def rel(p): return p.relative_to(ROOT).as_posix()
BASE = ROOT / '.run/r43-matting-3e550b21-a95c-4537-95a8-507db45ecb87'
SOURCE = ROOT / 'verification/r34-edge/original-decoded.png'
assert sha(SOURCE) == 'a651fa35df696cf6e6c815f9b84edecdf3136c1b76d098ec877452af41d478f6'
assert sha(BASE/'modnet.onnx') == '07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9'
regions = {'crown':(1390,2150,2110,2550), 'behind-ear':(1590,2550,1860,2870), 'shoulder':(1320,3080,1620,3380), 'trouser-leg':(1960,5060,2650,5340)}
paths=[SOURCE, BASE/'modnet.onnx', ROOT/'verification/r34-edge/alpha-native-f000.png']
for size in [512,1024]: paths += [BASE/f'candidate-{size}'/f for f in ['report.json','modnet-alpha-native.png','modnet-rgba-native.png','modnet-alpha-table.npy']]
before={rel(p):sha(p) for p in paths}
image=Image.open(SOURCE).convert('RGB')
alphas={'R34':Image.open(ROOT/'verification/r34-edge/alpha-native-f000.png').convert('L')}
results={}
for size in [512,1024]:
    candidate=BASE/f'candidate-{size}'
    alpha=Image.open(candidate/'modnet-alpha-native.png').convert('L'); alphas[str(size)]=alpha
    previous=json.loads((candidate/'report.json').read_text('utf8'))
    rgba=Image.open(candidate/'modnet-rgba-native.png').convert('RGBA')
    rgb_changes=0; alpha_changes=0
    for y in range(0,image.height,256):
        box=(0,y,image.width,min(image.height,y+256))
        rgb_changes += int(np.count_nonzero(np.any(np.array(image.crop(box))!=np.array(rgba.crop(box))[:,:,:3],axis=-1)))
        alpha_changes += int(np.count_nonzero(np.array(alpha.crop(box))!=np.array(rgba.crop(box))[:,:,3]))
    assert rgb_changes==0 and alpha_changes==0
    results[str(size)]={'priorReport':rel(candidate/'report.json'),'priorReportSha256':sha(candidate/'report.json'),'priorNetworkDimensions':previous['networkDimensions'],'priorInferenceSeconds':previous['inferenceSeconds'],'sourceRgbChangedPixels':rgb_changes,'cachedAlphaExportDifference':alpha_changes,'inferenceRerun':False}
    rgba.close()
for name,box in regions.items():
    original=image.crop(box);original.save(OUT/f'{name}-source.png')
    w,h=original.size
    for candidate,alpha in alphas.items():
        canvas=Image.new('RGB',(w,(h+24)*3),'#202225');draw=ImageDraw.Draw(canvas)
        for i,(label,bg) in enumerate([('white',255),('gray',128),('black',0)]):
            composite=Image.new('RGB',(w,h),(bg,bg,bg));composite.paste(original,mask=alpha.crop(box))
            canvas.paste(composite,(0,i*(h+24)+24));draw.text((6,i*(h+24)+6),candidate+' | '+label+' | native 1:1',fill='white')
        canvas.save(OUT/f'{name}-{candidate}-native.png')
assert {rel(p):sha(p) for p in paths}==before
(OUT/'runner.py').write_bytes(Path(__file__).read_bytes())
report={'status':'awaiting-visual-review','scope':'Review frozen MODNet candidates; no fresh model inference, server or product change','inputs':before,'sourceDimensions':list(image.size),'regions':regions,'candidates':results,'productIntegration':False,'licenseVerification':'not completed; do not redistribute candidate weights','groundTruthAlpha':False,'inputsUnchanged':True,'artifacts':{rel(p):sha(p) for p in OUT.glob('*.png')}}
(OUT/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n','utf8')
print(rel(OUT),flush=True)
