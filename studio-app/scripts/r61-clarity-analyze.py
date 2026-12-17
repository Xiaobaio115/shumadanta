"""Reuse frozen R60 diagnostic implementation; no directional acceptance gates."""
import importlib.util,json,hashlib
from pathlib import Path
import numpy as np
from PIL import Image,ImageDraw
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'verification/r61-clarity'
def load(p):return json.loads(p.read_text('utf8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def write(p,d):p.write_text(json.dumps(d,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
s=importlib.util.spec_from_file_location('r60_analysis',ROOT/'scripts/r60-detail-analyze.py');a=importlib.util.module_from_spec(s);s.loader.exec_module(a)
def main():
 p=load(OUT/'protocol.json');r=load(OUT/'report.json');old=load(ROOT/'verification/r59-detail/report.json');prev=load(ROOT/'verification/r60-detail/report.json')
 assert sha(ROOT/'scripts/r60-detail-analyze.py')==p['protectedReferences']['scripts/r60-detail-analyze.py']
 rows=[]
 for sample in p['samples']:
  sid=sample['id'];x=next(s for s in old['samples'] if s['id']==sid);y=next(s for s in prev['samples'] if s['id']==sid);z=next(s for s in r['samples'] if s['id']==sid)
  images={k:Image.open(ROOT/value['output']) for k,value in {'neutral':x['results']['neutral'],'legacy':x['results']['clarity'],'r60':y['results']['clarity'],'r61':z['results']['clarity']}.items()}
  for name,box in sample['crops'].items():
   crops={k:im.crop(box).convert('RGB') for k,im in images.items()};w,h=crops['neutral'].size
   sheet=Image.new('RGB',(2*w+12,2*(h+28)+12),'#202225');draw=ImageDraw.Draw(sheet)
   for i,(k,im) in enumerate(crops.items()):
    xx=(i%2)*(w+12);yy=(i//2)*(h+40);sheet.paste(im,(xx,yy+28));draw.text((xx+4,yy+7),{'neutral':'Neutral / 100%','legacy':'Legacy clarity .30','r60':'R60 clarity .30','r61':'R61 direction-preserving .30'}[k],fill='white')
   path=OUT/'crops'/(sid+'-'+name+'-compare.png');sheet.save(path)
   metrics={k:a.diagnostics(crops['neutral'],im) for k,im in crops.items()}
   n=np.asarray(crops['neutral'],dtype='int16');legacy=np.asarray(crops['legacy'],dtype='int16')-n
   changes={k:np.asarray(crops[k],dtype='int16')-n for k in ['r60','r61']}
   direction={k:{'oppositeLegacyChannelCount':int(np.count_nonzero(d.astype('int32')*legacy<0)),
    'exceedsLegacyGainChannelCount':int(np.count_nonzero(np.abs(d)>np.abs(legacy))),'changedPixelFraction':float(np.any(d!=0,axis=-1).mean())} for k,d in changes.items()}
   rows.append({'id':sid+'/'+name,'box':box,'sheet':path.relative_to(ROOT).as_posix(),'sheetSha256':sha(path),'metrics':metrics,'directionDiagnostics':direction})
   nval=metrics['neutral']['coherentGradientMagnitude'];oldval=metrics['legacy']['highPassLumaRms']
   print(sid+'/'+name+' contrast%='+str(round(100*(metrics['r61']['coherentGradientMagnitude']/nval-1),3))+' highpassVsLegacy%='+str(round(100*(metrics['r61']['highPassLumaRms']/oldval-1),3)),flush=True)
   for im in crops.values():im.close()
  for im in images.values():im.close()
 write(OUT/'objective-review.json',{'candidateSha256':p['candidateSha256'],'protocolSha256':sha(OUT/'protocol.json'),'analysisScriptSha256':sha(Path(__file__)),
 'metricsDefinition':load(ROOT/'verification/r60-detail/objective-review.json')['metricsDefinition'],
 'interpretation':'Descriptive proxies, not automatic A08 pass/fail gates. High-pass includes noise and signal; coherent gradient is not perceptual contrast; local-extrema excursion cannot prove broad halo absence. No clean reference. Check actual visual benefit and protection.',
 'rows':rows,'qualityAccepted':False,'productionIntegrated':False})
if __name__=='__main__':main()
