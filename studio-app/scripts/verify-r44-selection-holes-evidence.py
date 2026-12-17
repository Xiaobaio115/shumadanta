"""Read-only correspondence audit for R44 receipts. Does not start services or select a release."""
import hashlib
import json
from pathlib import Path
import sys
from datetime import datetime, timezone
from uuid import uuid4
from zipfile import ZipFile
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / '.run/r43-reliability-0b86f148-7c7d-4820-ae6a-47377c5670c4/report.json'
WORKER = ROOT / '.run/r44-worker-d85c5b80-fc51-4af1-955b-9d65497cdcf9/report.json'
HTTP = ROOT / '.run/r44-selection-holes-api-8b1876e9-a51b-4d66-bf1c-38f6d90a2b4f/report.json'
RUN = ROOT / '.run' / ('r44-selection-holes-closure-' + str(uuid4()))
RUN.mkdir()

def sha(p):
    with p.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()

def rel(p):
    return p.relative_to(ROOT).as_posix()

def files(p):
    if not p.exists():
        return []
    result = []
    for child in sorted(p.iterdir()):
        assert not child.is_symlink(), str(child)
        result.extend(files(child) if child.is_dir() else [child])
    return result

def manifest(p):
    return {rel(f): sha(f) for f in files(p)}

def read(p):
    return json.loads(p.read_text(encoding='utf-8'))

report = {'status': 'running', 'startedAt': datetime.now(timezone.utc).isoformat(),
          'runDir': rel(RUN), 'checks': [], 'scope': 'Read-only source/build/evidence correspondence; no HTTP, UI or image-quality acceptance',
          'inputReports': {rel(p): sha(p) for p in [BUILD, WORKER, HTTP]}}

def check(name, fn):
    result = fn()
    report['checks'].append({'name': name, 'passed': True, 'result': result})

def verify_hashes(values):
    for p, expected in values.items():
        assert sha(ROOT / p) == expected, p
    return {'matchedFiles': len(values)}

try:
    b, w, h = read(BUILD), read(WORKER), read(HTTP)
    assert b['status'] == w['status'] == 'passed'
    check('worker-runtime-test-evidence-hashes', lambda: verify_hashes({**w['runtimeFileHashes'], **w['testFileHashes'], **w['evidenceHashes']}))
    def backend_inputs():
        verify_hashes(b['inputs'])
        prefix = b['runDir'] + '/source/'
        source = {}
        for p, digest in b['inputs'].items():
            assert p.startswith(prefix)
            name = p[len(prefix):]
            if name == 'backend/pom.xml' or name.startswith('backend/src/main/resources/static/'):
                continue
            if name == 'backend/pom.original.xml':
                name = 'backend/pom.xml'
            source[name] = digest
        verify_hashes(source)
        current = {}
        for folder in ['backend/src/main', 'backend/src/test', 'database/migrations', 'contracts/fixtures']:
            current.update({p: v for p, v in manifest(ROOT / folder).items() if not p.startswith('backend/src/main/resources/static/')})
        current['backend/pom.xml'] = sha(ROOT / 'backend/pom.xml')
        assert source == current, 'Backend source file list or contents changed'
        return {'copiedInputs': len(b['inputs']), 'matchingCurrentInputs': len(source), 'generatedPomAndStaticExcludedFromCurrentSourceComparison': True}
    check('backend-source-test-migration-pom-correspondence', backend_inputs)
    def frontend_inputs():
        actual = {**manifest(ROOT / 'frontend/src'), **manifest(ROOT / 'frontend/public')}
        assert actual == b['frontendInputs'], 'Frontend product inputs changed'
        ft = read(ROOT / b['runDir'] / 'frontend-tests.json')
        assert ft['success'] and ft['numPassedTests'] == ft['numTotalTests'] == 2084
        assert ft['numFailedTests'] == ft['numPendingTests'] == ft['numTodoTests'] == 0
        declared = {str(Path(row['name']).resolve()) for row in ft['testResults']}
        config = (ROOT / 'frontend/vitest.config.ts').read_text(encoding='utf-8')
        assert 'include: ["tests/**/*.test.ts"]' in config, 'Review changed Vitest include rules'
        current = {str(p.resolve()) for p in files(ROOT / 'frontend/tests') if p.name.endswith('.test.ts')}
        assert declared == current, 'Frontend test file list changed'
        return {'productInputs': len(actual), 'tests': ft['numTotalTests'], 'testFiles': len(declared),
                'testFileHashesCapturedNowOnly': {rel(Path(p)): sha(Path(p)) for p in sorted(declared)},
                'limits': 'Build receipt hashes frontend src/public, not frontend test bodies/config. Current test names match executed report; hashes captured here do not prove pre-run content.'}
    check('frontend-source-and-executed-test-list', frontend_inputs)
    def junit():
        totals = dict.fromkeys(['tests', 'failures', 'errors', 'skipped'], 0)
        for suite in b['suites']:
            assert sha(ROOT / suite['file']) == suite['sha256']
            xml = ET.parse(ROOT / suite['file']).getroot()
            for key in totals:
                count = int(xml.attrib[key])
                assert count == suite[key]
                totals[key] += count
        assert totals == b['totals'] == {'tests': 1361, 'failures': 0, 'errors': 0, 'skipped': 0}
        wt = ET.parse(ROOT / w['runDir'] / 'tests.xml').getroot()
        suites = [wt] if wt.tag == 'testsuite' else list(wt)
        for key in totals:
            assert sum(int(s.attrib.get(key, 0)) for s in suites) == w[key]
        return {'backend': totals, 'workerTests': w['tests'], 'backendSuiteFiles': len(b['suites'])}
    check('junit-totals-and-receipt-integrity', junit)
    def jar_contents():
        jar = ROOT / b['webJar']['path']
        assert sha(jar) == b['webJar']['sha256']
        classes = ROOT / b['runDir'] / 'build/classes'
        contents = {f.relative_to(classes).as_posix(): sha(f) for f in files(classes)}
        with ZipFile(jar) as z:
            names = z.namelist()
            assert len(names) == len(set(names)), 'Duplicate JAR entries'
            embedded = {n[len('BOOT-INF/classes/'):]: hashlib.sha256(z.read(n)).hexdigest()
                        for n in names if n.startswith('BOOT-INF/classes/') and not n.endswith('/')}
        assert embedded == contents, 'JAR classes/resources differ from tested build output'
        static = ROOT / b['runDir'] / 'source/backend/src/main/resources/static'
        generated = {f.relative_to(static).as_posix(): sha(f) for f in files(static)}
        packaged = {p[len('static/'):]: v for p, v in embedded.items() if p.startswith('static/')}
        assert packaged == generated
        return {'jar': rel(jar), 'sha256': sha(jar), 'classesAndResources': len(contents), 'staticFiles': len(generated)}
    check('candidate-jar-and-generated-static-correspondence', jar_contents)
    def protected():
        for directory, expected in b['protectedBefore'].items():
            assert manifest(ROOT / directory) == expected, directory
        assert manifest(ROOT / 'data') == b['officialDataBefore']
        pointer = read(ROOT / 'releases/current-web-build.json')
        assert pointer['sha256'] == 'f707b384cf9b8703bbc9e57b98bb12aa8b39cfa9984310f3b39b0e2edcc34fca'
        assert sha(ROOT / pointer['jar']) == pointer['sha256']
        assert pointer['sha256'] != b['webJar']['sha256']
        return {'dataFiles': len(b['officialDataBefore']), 'protectedBuildFiles': {p: len(v) for p, v in b['protectedBefore'].items()},
                'selectedWebBuild': pointer, 'candidateSelected': False}
    check('formal-data-builds-and-selected-release-preserved', protected)
    def process_status():
        import psutil
        identities = [item for item in h['lifecycle'] if item['event'] == 'started']
        for identity in identities:
            try:
                proc = psutil.Process(identity['pid'])
                assert abs(proc.create_time() - identity['created']) > .001, 'Owned test process still alive'
            except psutil.NoSuchProcess:
                pass
        assert h['status'] == 'failed' and len(h['checks']) == 0 and h['portReleased']
        return {'ownedProcessIdentitiesChecked': len(identities), 'sameIdentityAlive': False,
                'historicalHTTPChecksPassed': 0, 'httpStillPending': True, 'portReleasedAtFailedRunEnd': h['portReleased']}
    check('failed-http-receipt-and-owned-process-cleanup', process_status)
    report['status'] = 'passed'
except Exception as exc:
    import traceback
    report['status'] = 'failed'
    report['error'] = traceback.format_exc()
finally:
    report['finishedAt'] = datetime.now(timezone.utc).isoformat()
    report['auditScriptSha256'] = sha(Path(__file__))
    (RUN / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'status': report['status'], 'report': rel(RUN / 'report.json'), 'checks': len(report['checks']), 'error': report.get('error')}, ensure_ascii=False))
sys.exit(0 if report['status'] == 'passed' else 1)
