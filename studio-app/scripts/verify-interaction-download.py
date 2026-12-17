"""Independent output checks; never import the worker renderer."""
import sys,json,hashlib,sqlite3
from pathlib import Path
import numpy as np
from PIL import Image
p=Path(sys.argv[1]);report=json.loads(p.read_text(encoding='utf-8'));checks=[]
for item in report['files']:
    file=Path(item['path']);content=file.read_bytes()
    assert hashlib.sha256(content).hexdigest()==item['artifact']['sha256'],item['name']+' hash'
    with Image.open(file) as image:
        assert image.size==(item['artifact']['width'],item['artifact']['height'])
        assert image.info.get('icc_profile'),item['name']+' missing ICC'
        if 'expectedSize' in item: assert image.size==tuple(item['expectedSize']),item['name']+' size'
        if item.get('sourceExact'):
            with Image.open(item['sourceExact']) as source: assert np.array_equal(np.array(image),np.array(source)),item['name']+' changed original pixels'
        checks.append({'name':item['name'],'width':image.width,'height':image.height,'sha256Verified':True})
for pair in report.get('pixelEqualPairs',[]):
    with Image.open(pair[0]) as a,Image.open(pair[1]) as b: assert np.array_equal(np.array(a),np.array(b)),str(pair)
metrics_checks=[]
# Read only the isolated acceptance database to verify worker computation, not UI labels.
with sqlite3.connect((p.parent/'data/app.db').resolve().as_uri()+'?mode=ro',uri=True) as db:
    for quality in ('exact','fast'):
        ticket=report['qualityJobs'][quality]
        row=db.execute("SELECT metrics_json FROM job_attempt WHERE job_id=? AND state='SUCCEEDED' ORDER BY attempt_no DESC LIMIT 1",(ticket['jobId'],)).fetchone()
        assert row is not None,quality+' completed metrics missing'
        metrics=json.loads(row[0])
        assert metrics['requestedPreviewQuality']==quality.upper()
        assert metrics['effectivePreviewQuality']==quality.upper()
        assert (metrics['sourceWidth'],metrics['sourceHeight'])==(2400,1600)
        expected=(640,427) if quality=='fast' else (2400,1600)
        assert (metrics['workingWidth'],metrics['workingHeight'])==expected
        metrics_checks.append({'quality':quality.upper(),'jobId':ticket['jobId'],'metrics':metrics})
result={'status':'passed','files':checks,'pixelEqualPairs':len(report.get('pixelEqualPairs',[])),'workingResolutionChecks':metrics_checks}
p.with_name('interaction-pixel-validation.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
print(json.dumps(result))
