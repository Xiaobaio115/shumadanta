"""Fetch explicitly identified NASA photographs for local quality review, never a product asset."""
from pathlib import Path
import urllib.request, urllib.parse, json, hashlib, re, gzip
from PIL import Image, ImageOps
root=Path(__file__).resolve().parents[1]
out=root/'verification/r10-samples';out.mkdir(parents=True,exist_ok=True)
def get(url):
    with urllib.request.urlopen(urllib.request.Request(url,headers={'Accept-Encoding':'identity'}),timeout=30) as res:
        b=res.read()
        return gzip.decompress(b) if b[:2]==b'\x1f\x8b' else b
ids=['NHQ202009150002','koichi-wakata-portrait_52232657212_o','NHQ202009150003']
records=[]
for ident in ids:
    url='https://images-api.nasa.gov/search?media_type=image&nasa_id='+urllib.parse.quote(ident)
    result=json.loads(get(url));(out/(ident+'-metadata.json')).write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    items=[i for i in result['collection']['items'] if i['data'][0]['nasa_id'].lower()==ident.lower()]
    if not items: raise RuntimeError('Exact source missing: '+ident)
    item=items[0]; link=next(l['href'] for l in item['links'] if '~medium.' in l['href'])
    payload=get(link); imagefile=out/(ident+'.jpg');imagefile.write_bytes(payload)
    with Image.open(imagefile) as im:
        normalized=ImageOps.exif_transpose(im).convert('RGB'); normalized.thumbnail((1280,1280));normalized.save(out/(ident+'.png'))
        size=normalized.size
    records.append({'id':ident,'metadataUrl':url,'downloadUrl':link,'metadata':item['data'][0],'file':imagefile.name,'sha256':hashlib.sha256(payload).hexdigest(),'normalizedFile':ident+'.png','size':size})
policy='https://www.nasa.gov/nasa-brand-center/images-and-media/'
policybytes=get(policy);(out/'nasa-media-policy.html').write_bytes(policybytes)
(out/'sources.json').write_text(json.dumps({'purpose':'Local software quality review only; no endorsement, no identity recognition or product distribution. NASA-origin credits checked, third-party SpaceX/GCTC images excluded.','policyUrl':policy,'policySha256':hashlib.sha256(policybytes).hexdigest(),'images':records},ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps({'downloaded':len(records),'ids':ids}))
