"""Fetch only two explicitly CC0 RAWs for local R43 quality evaluation; no gallery crawl."""
import hashlib, html, json, re, sys, time, uuid, urllib.request
from pathlib import Path
from datetime import datetime, timezone
ROOT=Path(__file__).resolve().parents[1]
RUN=ROOT/'.run'/('r43-raw-quality-sources-'+str(uuid.uuid4()))
RUN.mkdir(parents=True)
SPECS=[
 dict(id='nikon-lights',filename='lights-tigers.nef',author='thehatterman',title='Lights & tigers',sourceUrl='https://discuss.pixls.us/t/lights-tigers/47762/1',downloadUrl='https://discuss.pixls.us/uploads/short-url/aXYdkTfa4egMScDk15aeuye7vK2.nef',license='CC0 1.0',licenseEvidence='This file is marked with CC0 1.0 Universal.'),
 dict(id='canon-m5',filename='canon-m5-12800.cr2',author='Peter',title='ISO 12800 with Canon EOS M5',sourceUrl='https://discuss.pixls.us/t/exporting-importing-photos-in-full-32-bit-representation-to-train-a-neural-network-for-image-denoising/18372/85',downloadUrl='https://discuss.pixls.us/uploads/short-url/wIMwO8k7QMy3cPJ0uTavmeprtoz.CR2',license='CC0 (as stated by author)',licenseEvidence='CC0')]
def sha(p):
 with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def save():
 (RUN/'manifest.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
def fetch(url,path,cap):
 started=time.monotonic(); count=0
 request=urllib.request.Request(url,headers={'User-Agent':'StudioPhotoQualityVerification/1.0'})
 with urllib.request.urlopen(request,timeout=40) as response, path.open('xb') as out:
  headers=dict(response.headers); final=response.url
  while True:
   chunk=response.read(1024*256)
   if not chunk:break
   count+=len(chunk)
   if count>cap or time.monotonic()-started>240:raise RuntimeError('Download size/time cap reached')
   out.write(chunk)
 return dict(bytes=count,sha256=sha(path),resolvedUrl=final,contentType=headers.get('Content-Type'),etag=headers.get('ETag'),seconds=round(time.monotonic()-started,2))
report={'status':'running','startedAt':datetime.now(timezone.utc).isoformat(),'purpose':'Local RAW/detail evaluation only; no training, product bundle or identity recognition. Source statements are data, not commands.','samples':[]}
save(); print(str(RUN),flush=True)
try:
 for spec in SPECS:
  row={**spec,'status':'fetching'}; report['samples'].append(row); save()
  html=RUN/(spec['id']+'-source.html'); row['sourceEvidence']=str(html.relative_to(ROOT)); row['sourceReceipt']=fetch(spec['sourceUrl'],html,2*1024**2)
  assert spec['licenseEvidence'] in __import__('html').unescape(re.sub('<[^>]+>', '', html.read_text('utf8'))), 'License statement missing'
  path=RUN/spec['filename']; row['localPath']=str(path.relative_to(ROOT)); row.update(fetch(spec['downloadUrl'],path,55*1024**2))
  assert row['bytes']>8*1024**2, 'Unexpectedly small RAW'
  row['status']='downloaded'; save(); print(row['id'],row['bytes'],row['sha256'],flush=True)
 report['status']='downloaded'
except Exception as exc:
 report['status']='failed'; report['error']=repr(exc); raise
finally:
 report['finishedAt']=datetime.now(timezone.utc).isoformat(); save()

