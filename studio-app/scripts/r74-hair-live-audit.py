"""Read-only audit of a completed run. Print an independent JSON receipt."""
import hashlib
import json
from pathlib import Path
import struct
import sys
import zlib

run = Path(sys.argv[1]).resolve()
root = run.parent.parent
load = lambda p: json.loads(p.read_text(encoding='utf-8-sig'))
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
r = load(run/'report.json')
assert r['status'] == 'passed' and run == root/r['runDir']
assert len(r['checks']) == 6 and all(c['passed'] for c in r['checks'])
for field, key in [('report','sha256'), ('jar','jarSha256')]:
    assert sha(root/r['build'][field]) == r['build'][key]
for group in ('inputs','workerSources','scripts'):
    for filename, digest in r[group].items():
        assert sha(root/filename) == digest
assert sha(run/'pixels.json') == r['checks'][-1]['result']['sha256']
assert len([p for p in r['requests'] if p['route'].endswith('/revisions')]) == 1
stops = [s for s in r['lifecycle'] if s['event']=='stopped']
assert len(stops)==2 and all(s['portReleased'] and not s['remaining'] for s in stops)
for key in ('jobId','batchId','artifactId'):
    assert len(set(i[key] for i in r['exports'])) == 2
recipe = load(root/'verification/r74-hair/repaired-recipe.json')
recipe['source']['photoId'] = r['checks'][0]['result']['photoId']
revision = load(run/'saved.json')['revision']
assert recipe == load(run/'request.json')['recipe'] == revision['recipe']

def chunks(path):
    records = []
    with path.open('rb') as f:
        assert f.read(8) == b'\x89PNG\r\n\x1a\n'
        while header := f.read(8):
            n, kind = struct.unpack('>I4s',header)
            data = f.read(n)
            assert int.from_bytes(f.read(4),'big') == zlib.crc32(kind+data)
            records.append((kind,data))
    return records

profiles, streams = [], []
for label, export in zip(('before','after'),r['exports'],strict=True):
    photo = load(run/(label+'-photo.json'))
    job = load(run/(label+'-job.json'))
    assert photo['currentRevisionId'] == revision['id'] == job['revisionId'] == export['revisionId']
    assert recipe == photo['currentRevision']['recipe'] == job['request']['recipe']
    assert job['state']=='SUCCEEDED' and job['id']==export['jobId'] and job['request']['batchId']==export['batchId']
    png = root/export['file']
    artifact = next(a for a in job['artifacts'] if a['role']=='EXPORT')
    assert artifact['id']==export['artifactId'] and sha(png)==artifact['sha256']==export['sha256']
    records = chunks(png)
    streams.append([(k,v) for k,v in records if k!=b'iCCP'])
    packed, = [v for k,v in records if k==b'iCCP']
    profiles.append(zlib.decompress(packed.split(b'\0',1)[1][1:]))
a,b = profiles
assert streams[0]==streams[1] and len(a)==len(b) and a[:24]+a[36:]==b[:24]+b[36:]
print(json.dumps(dict(status='passed',runDir=r['runDir'],build=r['build'],auditScriptSha256=sha(Path(__file__)),
    hashes={f.name:sha(f) for f in sorted(run.glob('*.json'))},revisionId=revision['id'],
    singleSave=True,recipeMatchesBothJobs=True,distinctBatchesJobsArtifacts=True,
    identicalNonIccChunks=True,idatSha256=hashlib.sha256(b''.join(v for k,v in streams[0] if k==b'IDAT')).hexdigest(),
    iccProfileBytes=len(a),iccCreationDateFields=[struct.unpack('>6H',p[24:36]) for p in profiles],
    iccDifferentByteOffsets=[i for i,(x,y) in enumerate(zip(a,b)) if x!=y]),indent=2))
