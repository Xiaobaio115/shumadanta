"""Build an allowlisted Web runtime bundle. Never include user data or virtualenv."""
from pathlib import Path
import argparse
import hashlib
import json
from datetime import datetime, timezone
import zipfile

parser = argparse.ArgumentParser()
parser.add_argument('--release', choices=['r1','r2','r3','r4','r5','r6','r7','r8','r9','r10','r11','r12','r13','r15','r16','r17','r18','r19','r20','r21','r22'], default='r1')
release = parser.parse_args().release
worker_evidence = {'r20': 'r19', 'r22': 'r21'}.get(release, release)
app = Path(__file__).resolve().parents[1]
project = app.parent
bundle = f'digitaltart-{release}-local-web'
output = app / 'releases'
output.mkdir(exist_ok=True)
files = [
    project / '启动数码蛋挞.cmd', project / '检查运行环境.cmd',
    project / '交付使用说明.md', project / '首次安装运行依赖.cmd',
    app / 'backend/target/studio-backend-0.1.0.jar',
    app / 'worker/requirements.txt', app / 'worker/README.md',
    *[app / 'scripts' / name for name in ('start.mjs','dev.mjs','environment.mjs','doctor.mjs','setup-runtime.ps1')],
    *sorted((app / 'worker/studio_worker').glob('*.py')),
]
if release in ('r8','r9','r10','r11'):
    files += [app / 'worker/requirements-face.txt', *[app / 'worker/models' / name for name in ('face_detection_yunet_2023mar.onnx','YUNET-LICENSE.txt','yunet-manifest.json')], app / 'worker/FACE-DETECTION.md', app / 'contracts/RELEASE-R8-FACE-DETECTION.md']
if release in ('r9','r10','r11'):
    files += [app / 'contracts/RELEASE-R9-FACE-PROTECTION.md']
if release in ('r10','r11'):
    files += [app / 'contracts/RELEASE-R10-SKIN-RANGE.md']
if release == 'r11':
    files += [app / 'worker/requirements-landmarks.txt', app / 'worker/FACE-LANDMARKS.md', app / 'contracts/RELEASE-R11-FACE-LANDMARKS.md',
              *[app / 'worker/models' / name for name in ('face_landmarker.task','MEDIAPIPE-LICENSE.txt','mediapipe-manifest.json','MEDIAPIPE-NOTICES.md','face-landmarker-selftest.png','face-mesh-v2-model-card.pdf','face-detector-model-card.pdf','face-blendshape-v2-model-card.pdf')]]
if release in ('r15', 'r16', 'r17', 'r18','r19','r20','r21','r22'):
    files += [app / 'worker/requirements-face.txt', app / 'worker/requirements-landmarks.txt',
              app / 'worker/FACE-DETECTION.md', app / 'worker/FACE-LANDMARKS.md',
              *[app / 'worker/models' / name for name in (
                  'face_detection_yunet_2023mar.onnx', 'YUNET-LICENSE.txt', 'yunet-manifest.json',
                  'face_landmarker.task', 'MEDIAPIPE-LICENSE.txt', 'mediapipe-manifest.json',
                  'MEDIAPIPE-NOTICES.md', 'face-landmarker-selftest.png', 'face-mesh-v2-model-card.pdf',
                  'face-detector-model-card.pdf', 'face-blendshape-v2-model-card.pdf', 'selfie_multiclass_256x256.tflite')],
              app / 'contracts/RELEASE-M3-SUBJECT-SEG.md', app / 'contracts/RELEASE-R15-OBJECT-SELECTION.md',
              app / 'verification/R15-DELIVERY.md',
              *[app / 'verification' / name for name in (
                  'r15-object-selection-e2e.json', 'r11-release-e2e.json', 'r12-lasso-e2e.json',
                  'r13-beauty-e2e.json', 'm3-easy-background.json', 'm3-subject-classes.json',
                  'worker-suite-r15-final.log', 'r15-professional-refined.png', 'r15-easy-mode.png')]]
    object_selection = json.loads((app / 'verification/r15-object-selection-e2e.json').read_text(encoding='utf-8'))
    assert object_selection['status'] == 'passed', 'Run R15 object selection acceptance before packaging'
    for relative, digest in object_selection['runtimeFileHashes'].items():
        assert hashlib.sha256((app / relative).read_bytes()).hexdigest() == digest, f'Changed since R15 acceptance: {relative}'
    for name in ('m3-easy-background.json', 'm3-subject-classes.json'):
        modes = json.loads((app / 'verification' / name).read_text(encoding='utf-8'))
        assert modes['status'] == 'passed', f'Mode regression must pass: {name}'
if release in ('r12', 'r13', 'r15', 'r16', 'r17', 'r18','r19','r20','r21','r22'):
    if release in ('r13', 'r15', 'r16', 'r17', 'r18','r19','r20','r21','r22'):
        files += [app / 'contracts/RELEASE-R13-NATURAL-BEAUTY.md', app / 'contracts/RELEASE-R12-SMART-SELECTION.md']
        beauty = json.loads((app / 'verification/r13-beauty-e2e.json').read_text(encoding='utf-8'))
        assert beauty['status'] == 'passed', 'Run scripts/verify-beauty.mjs before packaging'
    else:
        files += [app / 'contracts/RELEASE-R12-SMART-SELECTION.md']
    lasso = json.loads((app / 'verification/r12-lasso-e2e.json').read_text(encoding='utf-8'))
    assert lasso['status'] == 'passed', 'Run scripts/verify-lasso.mjs before packaging'
    acceptance = json.loads((app / 'verification/r11-release-e2e.json').read_text(encoding='utf-8'))
    assert acceptance['status'] == 'passed', 'R11 regression acceptance must pass on the same build'
else:
    acceptance = json.loads((app / f'verification/{release}-release-e2e.json').read_text(encoding='utf-8'))
assert acceptance['status'] == 'passed', 'Run the release acceptance before packaging'
for relative, digest in acceptance['runtimeFileHashes'].items():
    assert hashlib.sha256((app / relative).read_bytes()).hexdigest() == digest, f'Changed since acceptance: {relative}'
if release in ('r16', 'r17', 'r18','r19','r20','r21','r22'):
    files += [app / 'contracts/RELEASE-R16-BEAUTY-QUALITY.md',
              app / 'verification/R16-DELIVERY.md',
              app / 'verification/r16-beauty-quality.json',
              app / 'verification/r16-beauty-baseline.json',
              app / 'verification/r16-beauty-sample-audit.json']
    quality = json.loads((app / 'verification/r16-beauty-quality.json').read_text(encoding='utf-8'))
    assert quality['status'] == 'passed' and quality['runtimeFilesUnchanged'], 'R16 quality acceptance must pass'
    assert quality['independentSourceCount'] == 4 and quality['syntheticVariantCount'] == 8
    assert len(quality['checks']) == 12 and all(check['passed'] for check in quality['checks'])
    assert not quality['pageErrors'] and not quality['unexpectedHttpErrors']
    sample_audit = json.loads((app / 'verification/r16-beauty-sample-audit.json').read_text(encoding='utf-8'))
    assert sample_audit['status'] == 'passed'
    assert sample_audit['sourceReportSha256'] == hashlib.sha256((app / 'verification/r16-beauty-quality.json').read_bytes()).hexdigest()
    assert len(sample_audit['checks']) == 12 and all(check['passed'] for check in sample_audit['checks'])
    for relative, digest in quality['runtimeFileHashes'].items():
        assert hashlib.sha256((app / relative).read_bytes()).hexdigest() == digest, f'Changed since R16 acceptance: {relative}'
if release in ('r17', 'r18','r19','r20','r21','r22'):
    files += [app / 'contracts/RELEASE-R17-LIP-MAKEUP.md', app / 'verification/R17-DELIVERY.md',
              app / 'verification/r17-lip-makeup-e2e.json',
              app / 'verification/r17-lip-makeup/pixel-metrics.json',
              app / 'verification/r17-lip-makeup/smile-metrics.json']
    lips = json.loads((app / 'verification/r17-lip-makeup-e2e.json').read_text(encoding='utf-8'))
    assert lips['status'] == 'passed' and lips['runtimeFilesUnchanged'], 'R17 lip acceptance must pass'
    assert len(lips['checks']) == 8 and all(check['passed'] for check in lips['checks'])
    assert not lips['pageErrors'] and not lips.get('failedResponses'), 'Unexpected R17 browser errors'
    for relative, digest in lips['runtimeFileHashes'].items():
        assert hashlib.sha256((app / relative).read_bytes()).hexdigest() == digest, f'Changed since R17 acceptance: {relative}'
    assert lips['build']['jarSha256'] == acceptance['jarSha256']
    assert acceptance['runtimeFilesUnchanged'] and len(acceptance['checks']) == 162
    # Fixed report names are reused across releases: require every supporting suite
    # to come from this serial acceptance run, not a green record from an older JAR.
    for name, count in [('r12-lasso-e2e.json',6), ('r13-beauty-e2e.json',7),
                        ('r15-object-selection-e2e.json',10), ('m3-easy-background.json',6),
                        ('m3-subject-classes.json',5), ('r16-beauty-quality.json',12)]:
        suite = json.loads((app / 'verification' / name).read_text(encoding='utf-8'))
        assert suite['status'] == 'passed' and len(suite['checks']) == count, name
        assert all(check['passed'] for check in suite['checks']), name
        assert not suite.get('pageErrors') and not suite.get('failedResponses') and not suite.get('unexpectedHttpErrors'), f'Unexpected browser errors: {name}'
        assert acceptance['finishedAt'] <= suite['startedAt'] <= suite['finishedAt'] <= quality['finishedAt'], f'Stale supporting report: {name}'
    for name, check_index in [('pixel-metrics.json',5), ('smile-metrics.json',7)]:
        metrics = json.loads((app / 'verification/r17-lip-makeup' / name).read_text(encoding='utf-8'))
        assert metrics == lips['checks'][check_index]['details'], f'Detached metrics: {name}'
        assert metrics['status'] == 'passed' and metrics['changedLipPixels'] > 0
        assert metrics['outsideMaxDelta'] == 0 and metrics['oralCoreMaxDelta'] == 0
    assert lips['checks'][7]['details']['oralCorePixels'] > 0, 'Open-mouth sample must have a measurable core'
if release in ('r18', 'r19','r20','r21','r22'):
    files += [app / 'contracts/RELEASE-R18-HAIR-MAKEUP.md', app / 'verification/R18-DELIVERY.md',
              app / 'verification/r18-hair-makeup-e2e.json',
              app / 'verification/r18-hair-makeup/pixel-metrics.json',
              app / 'verification/r18-hair-makeup/portrait-metrics.json',
              app / f'verification/worker-suite-{worker_evidence}-final.log',
              app / f'verification/worker-suite-{worker_evidence}-final.xml',
              app / 'verification/r18-hair-sample-screening.json']
    hair = json.loads((app / 'verification/r18-hair-makeup-e2e.json').read_text(encoding='utf-8'))
    assert hair['status'] == 'passed' and hair['runtimeFilesUnchanged'], 'R18 hair acceptance must pass'
    assert len(hair['checks']) == 8 and all(check['passed'] for check in hair['checks'])
    assert not hair['pageErrors'] and not hair.get('failedResponses'), 'Unexpected R18 browser errors'
    for relative, digest in hair['runtimeFileHashes'].items():
        assert hashlib.sha256((app / relative).read_bytes()).hexdigest() == digest, f'Changed since R18 acceptance: {relative}'
    assert hair['build']['jarSha256'] == acceptance['jarSha256']
    assert quality['finishedAt'] <= lips['startedAt'] <= lips['finishedAt'] <= hair['startedAt'] <= hair['finishedAt'], 'Stale makeup reports'
    for name, index in [('pixel-metrics.json',5), ('portrait-metrics.json',6)]:
        metrics = json.loads((app / 'verification/r18-hair-makeup' / name).read_text(encoding='utf-8'))
        assert metrics == hair['checks'][index]['details'], f'Detached hair metrics: {name}'
        assert metrics['status'] == 'passed' and metrics['changedHairPixels'] > 50
        assert metrics['outsideMaxDelta'] == 0 and metrics['alphaMaxDelta'] == 0
    recovery = hair['checks'][7]['details']
    assert recovery['zeroAmountPixelsIdentical'], 'No-op recovery must preserve pixels'
    assert {sample['sample'] for sample in recovery['samples']} == {'no-hair', 'small-hair', 'blank'}
    assert all(sample['recoveryOnDisable'] and sample['zeroAmountPixelsIdentical'] for sample in recovery['samples'])
    import xml.etree.ElementTree as ET
    worker_suites = ET.parse(app / f'verification/worker-suite-{worker_evidence}-final.xml').getroot().findall('testsuite')
    assert worker_suites
    worker_count = sum(int(suite.get('tests', 0)) for suite in worker_suites)
    assert worker_count == 1914 if release == 'r18' else worker_count > 1914
    assert all(all(int(suite.get(field, 0)) == 0 for field in ('failures', 'errors', 'skipped')) for suite in worker_suites)
if release in ('r19', 'r20', 'r21','r22'):
    files += [app / 'contracts/RELEASE-R19-ALPHA-REFINE.md', app / 'verification/R19-DELIVERY.md',
              app / 'verification/r19-alpha-refine-e2e.json']
    refine = json.loads((app / 'verification/r19-alpha-refine-e2e.json').read_text(encoding='utf-8'))
    assert refine['status'] == 'passed' and refine['runtimeFilesUnchanged']
    assert len(refine['checks']) == 11 and all(check['passed'] for check in refine['checks'])
    assert not refine['pageErrors'] and not refine.get('failedResponses')
    for relative, digest in refine['runtimeFileHashes'].items():
        assert hashlib.sha256((app / relative).read_bytes()).hexdigest() == digest, f'Changed since R19 acceptance: {relative}'
    assert refine['build']['jarSha256'] == acceptance['jarSha256']
    assert hair['finishedAt'] <= refine['startedAt']
    pixels = refine['checks'][5]['details']
    assert pixels['changedAlphaPixels'] > 0 and all(pixels[k] for k in ('outsideUnchanged','rgbUnchanged','previewExportEqual'))
if release in ('r20', 'r21','r22'):
    previous_finish = None
    for name in ['r11-release-e2e.json','r12-lasso-e2e.json','r13-beauty-e2e.json','r15-object-selection-e2e.json','m3-easy-background.json','m3-subject-classes.json','r16-beauty-quality.json','r17-lip-makeup-e2e.json','r18-hair-makeup-e2e.json','r19-alpha-refine-e2e.json','r20-brow-makeup-e2e.json']:
        suite = json.loads((app / 'verification' / name).read_text(encoding='utf-8'))
        assert suite['status'] == 'passed' and suite['startedAt'] <= suite['finishedAt'], name
        assert previous_finish is None or previous_finish <= suite['startedAt'], f'Not a sequential fresh run: {name}'
        previous_finish = suite['finishedAt']
    files += [app / 'contracts/RELEASE-R20-BROW-MAKEUP.md', app / 'verification/R20-DELIVERY.md',
              app / 'verification/r20-brow-makeup-e2e.json',
              app / 'verification/r20-brow-makeup/pixel-metrics.json', app / 'verification/r20-brow-makeup/smile-metrics.json']
    brows = json.loads((app / 'verification/r20-brow-makeup-e2e.json').read_text(encoding='utf-8'))
    assert brows['status'] == 'passed' and brows['runtimeFilesUnchanged']
    assert len(brows['checks']) == 10 and all(check['passed'] for check in brows['checks'])
    assert not brows['pageErrors'] and not brows.get('failedResponses')
    for relative, digest in brows['runtimeFileHashes'].items():
        assert hashlib.sha256((app / relative).read_bytes()).hexdigest() == digest, f'Changed since R20 acceptance: {relative}'
    assert brows['build']['jarSha256'] == acceptance['jarSha256']
    assert refine['finishedAt'] <= brows['startedAt'], 'Brow acceptance must follow regression on the same build'
    for name, index in [('pixel-metrics.json',6), ('smile-metrics.json',8)]:
        metrics = json.loads((app / 'verification/r20-brow-makeup' / name).read_text(encoding='utf-8'))
        assert metrics == brows['checks'][index]['details'], f'Detached brow metrics: {name}'
        assert metrics['status'] == 'passed' and metrics['changedBrowPixels'] > 0
        assert metrics['outsideMaxDelta'] == metrics['eyesCoreMaxDelta'] == metrics['lipsCoreMaxDelta'] == 0
        assert metrics['alphaUnchanged'] and metrics['eyesCorePixels'] > 0 and metrics['lipsCorePixels'] > 0
    assert brows['checks'][6]['details']['previewMatchesJpegEncodedExport'] and brows['checks'][6]['details']['zeroRestoresOriginal']
    if release == 'r20':
        # Worker unit evidence is carried forward only for byte-identical runtime inputs.
        with zipfile.ZipFile(app / 'verification/r19-evidence-before-r20.zip') as archive:
            previous = json.loads(archive.read('verification/r19-alpha-refine-e2e.json'))
        prior_worker = {k:v for k,v in previous['runtimeFileHashes'].items() if k.startswith('worker/')}
        current_worker = {k:v for k,v in brows['runtimeFileHashes'].items() if k.startswith('worker/')}
        assert prior_worker and prior_worker == current_worker, 'Worker runtime file set changed since R19'
        for relative, digest in prior_worker.items():
            if relative.startswith('worker/'):
                assert hashlib.sha256((app / relative).read_bytes()).hexdigest() == digest, f'Worker changed since R19 unit evidence: {relative}'
if release in ('r21', 'r22'):
    transform = json.loads((app / 'verification/r21-alpha-transform-e2e.json').read_text(encoding='utf-8'))
    assert transform['status'] == 'passed' and transform['runtimeFilesUnchanged']
    assert len(transform['checks']) == 10 and all(check['passed'] for check in transform['checks'])
    assert not transform.get('pageErrors') and not transform.get('failedResponses')
    for relative, digest in transform['runtimeFileHashes'].items():
        assert hashlib.sha256((app / relative).read_bytes()).hexdigest() == digest, f'Changed since R21 acceptance: {relative}'
    assert transform['build']['jarSha256'] == acceptance['jarSha256']
    assert brows['finishedAt'] <= transform['startedAt'] <= transform['finishedAt']
    pixels = transform['checks'][3]['details']
    assert pixels['maxAlphaDifference'] <= 1 and pixels['changedAlphaPixels'] > 0
    assert pixels['rgbUnchanged'] and pixels['previewExportEqual']
    frontend = json.loads((app / f'verification/{release}-frontend-tests.json').read_text(encoding='utf-8'))
    assert frontend['success'] and frontend['numTotalTests'] == frontend['numPassedTests'] == (730 if release == 'r21' else 761)
    assert frontend['numFailedTests'] == frontend['numPendingTests'] == 0
    assert worker_count == 1954, 'Run the complete R21 Worker suite'
    files += [app / 'contracts/RELEASE-R21-ALPHA-TRANSFORM.md', app / 'verification/R21-DELIVERY.md',
              app / 'verification/r21-alpha-transform-e2e.json', app / f'verification/{release}-frontend-tests.json']
if release == 'r22':
    eyeshadow = json.loads((app / 'verification/r22-eyeshadow-makeup-e2e.json').read_text(encoding='utf-8'))
    assert eyeshadow['status'] == 'passed' and eyeshadow['runtimeFilesUnchanged']
    assert len(eyeshadow['checks']) == 10 and all(check['passed'] for check in eyeshadow['checks'])
    assert not eyeshadow.get('pageErrors') and not eyeshadow.get('failedResponses')
    assert transform['finishedAt'] <= eyeshadow['startedAt'] <= eyeshadow['finishedAt']
    assert eyeshadow['build']['jarSha256'] == acceptance['jarSha256']
    for relative, digest in eyeshadow['runtimeFileHashes'].items():
        assert hashlib.sha256((app / relative).read_bytes()).hexdigest() == digest, f'Changed since R22 acceptance: {relative}'
    for name, index in [('pixel-metrics.json', 6), ('smile-metrics.json', 8)]:
        metrics = json.loads((app / 'verification/r22-eyeshadow-makeup' / name).read_text(encoding='utf-8'))
        assert metrics == eyeshadow['checks'][index]['details']
        assert metrics['status'] == 'passed' and metrics['changedEyeshadowPixels'] > 0
        assert metrics['outsideMaxDelta'] == 0 and metrics['alphaUnchanged']
        for feature in ('eyes', 'brows', 'lips'):
            assert metrics[feature+'CorePixels'] > 0 and metrics[feature+'CoreMaxDelta'] == 0
    assert eyeshadow['checks'][6]['details']['previewMatchesJpegEncodedExport'] and eyeshadow['checks'][6]['details']['zeroRestoresOriginal']
    with zipfile.ZipFile(app / 'verification/r21-evidence-before-r22.zip') as previous_archive:
        previous = json.loads(previous_archive.read('verification/r21-alpha-transform-e2e.json'))
    previous_worker = {k:v for k,v in previous['runtimeFileHashes'].items() if k.startswith('worker/')}
    current_worker = {k:v for k,v in eyeshadow['runtimeFileHashes'].items() if k.startswith('worker/')}
    assert previous_worker and previous_worker == current_worker, 'Worker runtime changed since R21 unit evidence'
    files += [app / 'contracts/RELEASE-R22-EYESHADOW.md', app / 'verification/R22-DELIVERY.md',
              app / 'verification/r22-eyeshadow-makeup-e2e.json',
              app / 'verification/r22-eyeshadow-makeup/pixel-metrics.json',
              app / 'verification/r22-eyeshadow-makeup/smile-metrics.json']
records = []
for file in files:
    if not file.is_file() or file.is_symlink():
        raise RuntimeError(f'Missing or unsafe release input: {file}')
    relative = file.relative_to(project).as_posix()
    content = file.read_bytes()
    records.append({'path': relative, 'size': len(content), 'sha256': hashlib.sha256(content).hexdigest()})
manifest = {'schemaVersion':1, 'product':'数码蛋挞', 'release':release.upper()+'-local-web',
            'createdAt':datetime.now(timezone.utc).isoformat(),
            'requirements':['Windows x64','Node.js 22+','Java 17+','Python 3.12 environment with worker requirements'],
            'scope':('Local Web runtime with MIT YuNet and Apache-2.0 MediaPipe weights; no JRE/Node/Python, private photos, or user database' if release in ('r11','r12','r13','r15','r16','r17','r18','r19','r20','r21','r22') else 'Local Web runtime with MIT YuNet weights; no JRE/Node/Python, private photos, or user database' if release in ('r8','r9','r10','r11') else 'Local Web runtime; no bundled JRE/Node/Python, AI weights, private photos, or user database'), 'files':records}
archive = output / (bundle + '.zip')
with zipfile.ZipFile(archive, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
    for file, record in zip(files, records):
        z.write(file, bundle + '/' + record['path'])
    z.writestr(bundle + '/release-manifest.json', json.dumps(manifest,ensure_ascii=False,indent=2))
with zipfile.ZipFile(archive) as z:
    assert z.testzip() is None
    assert len(z.namelist()) == len(records) + 1
    for record in records:
        payload = z.read(bundle + '/' + record['path'])
        assert hashlib.sha256(payload).hexdigest() == record['sha256']
result = {'status':'passed','archive':str(archive),'bytes':archive.stat().st_size,
          'sha256':hashlib.sha256(archive.read_bytes()).hexdigest(),'files':len(records),
          'contentsVerified':True,'manifest':manifest}
(app / f'verification/{release}-package.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(json.dumps({k:v for k,v in result.items() if k!='manifest'},ensure_ascii=True))
