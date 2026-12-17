"""Fetch a bounded set of public, licensed photo validation samples serially."""
from pathlib import Path
import hashlib, html, json, re, time
from urllib.parse import urlsplit
import requests
ROOT=Path(__file__).resolve().parents[1]
SOURCES=ROOT/'verification/r25-sources'; OUT=ROOT/'verification/r25-samples'
SELECTED={28489463:('closed-eyes-hat.jpg','closed eyes, frontal candidate'),11535155:('closed-eyes-event.jpg','closed eyes, event candidate'),91221425:('closed-eyes-mono.jpg','closed eyes, monochrome'),29841061:('closed-eyes-color.jpg','closed eyes, outdoor color'),34071097:('profile-man.jpg','severe profile'),75229326:('profile-woman.jpg','profile'),153433954:('group-four.jpg','multiple people'),63799210:('singer.jpg','closed eyes, microphone occlusion, mixed lighting')}
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def main():
 OUT.mkdir(exist_ok=True)
 data=json.loads((SOURCES/'candidates.json').read_text(encoding='utf-8'))['query']['pages']
 data.update(json.loads((SOURCES/'profile-final-candidates.json').read_text(encoding='utf-8'))['query']['pages'])
 session=requests.Session();session.headers['User-Agent']='DigitalTartQualityResearch/1.0 (local photo editor validation)'
 manifest={'purpose':'Local quality validation only; no samples or derived images in runtime package. Not a calibrated population benchmark.','samples':[]}
 for page_id,(name,scenario) in SELECTED.items():
  p=data[str(page_id)];info=p['imageinfo'][0];meta=info['extmetadata']
  clean=lambda key:html.unescape(re.sub('<[^>]+>','',meta.get(key,{}).get('value','')))
  assert clean('LicenseShortName') in {'CC0','CC BY-SA 2.0','CC BY-SA 3.0','CC BY-SA 4.0','CC BY 4.0','Public domain'}
  assert info['size']<25*1024**2 and info['width']*info['height']<=25_000_000
  page=session.get('https://commons.wikimedia.org/w/api.php',params={'action':'query','format':'json','pageids':page_id,'prop':'revisions','rvprop':'content|ids|timestamp','rvslots':'main'},timeout=(15,30));page.raise_for_status()
  evidence=SOURCES/f'page-{page_id}.json';evidence.write_text(page.text,encoding='utf-8')
  dest=OUT/name;url=info['url'].split('?')[0];assert urlsplit(url).hostname=='upload.wikimedia.org'
  if not dest.exists():
   temp=dest.with_suffix('.download');count=0
   with session.get(url,stream=True,timeout=(15,40)) as response:
    response.raise_for_status()
    with temp.open('wb') as stream:
     for chunk in response.iter_content(256*1024):
      count+=len(chunk)
      if count>info['size']:raise ValueError('download larger than metadata')
      stream.write(chunk)
   assert count==info['size']
   assert hashlib.sha1(temp.read_bytes()).hexdigest()==info['sha1']
   temp.replace(dest)
  assert dest.stat().st_size==info['size'] and hashlib.sha1(dest.read_bytes()).hexdigest()==info['sha1']
  entry={'id':page_id,'title':p['title'],'filename':name,'scenarioToReview':scenario,'localPath':dest.relative_to(ROOT).as_posix(),'pageUrl':info['descriptionurl'],'downloadUrl':url,'author':clean('Artist'),'credit':clean('Credit'),'license':clean('LicenseShortName'),'licenseUrl':clean('LicenseUrl'),'bytes':dest.stat().st_size,'sha256':sha(dest),'repositorySha1':info['sha1'],'width':info['width'],'height':info['height'],'sourceEvidence':evidence.relative_to(ROOT).as_posix(),'sourceEvidenceSha256':sha(evidence),'metadataEvidence':('verification/r25-sources/profile-final-candidates.json' if page_id in (34071097,75229326) else 'verification/r25-sources/candidates.json'),'metadataEvidenceSha256':sha(SOURCES/('profile-final-candidates.json' if page_id in (34071097,75229326) else 'candidates.json')),'status':'downloaded'}
  manifest['samples'].append(entry);(OUT/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n',encoding='utf-8');print(json.dumps(entry,ensure_ascii=False),flush=True)
if __name__=='__main__': main()
