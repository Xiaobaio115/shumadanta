"""Read-only cross-check of keyboard UI, saved output, build and retained receipts.

No browser/service starts. Test suites are not rerun; Java/Worker reuse is explicit.
A copied SQLite database includes its WAL so the evidence source is never opened.
"""
from pathlib import Path
from datetime import datetime, timezone
import hashlib, json, shutil, sqlite3, uuid, zipfile
import xml.etree.ElementTree as ET
from PIL import Image
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
RUN = ROOT / '.run' / ('r43-accessibility-audit-' + str(uuid.uuid4()))
RUN.mkdir()
(RUN / 'audit.py').write_bytes(Path(__file__).read_bytes())
report = {'status': 'running', 'startedAt': datetime.now(timezone.utc).isoformat(),
          'hashChecks': 0, 'checks': [], 'stageClosure': False,
          'independentHumanAcceptance': False, 'servicesStarted': False}

def load(p):
    return json.loads(p.read_text('utf8'))

def sha(p):
    assert p.is_file() and not p.is_symlink() and p.name.lower() != 'contact.jpg', p
    with p.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()

def verify(item):
    p = ROOT / item.get('path', item.get('file', ''))
    assert sha(p) == item['sha256'], str(p)
    report['hashChecks'] += 1

def manifest(p):
    return {f.relative_to(ROOT).as_posix(): sha(f) for f in sorted(p.rglob('*')) if f.is_file()}

def hashes(items):
    for name, digest in items.items():
        verify({'path': name, 'sha256': digest})

def check(name, **details):
    report['checks'].append({'name': name, 'passed': True, **details})

def source_map(receipt):
    result = {}
    prefix = receipt['runDir'] + '/source/'
    for name, digest in receipt['inputs'].items():
        assert name.startswith(prefix), name
        verify({'path': name, 'sha256': digest})
        target = name[len(prefix):]
        if target == 'backend/pom.xml' or target.startswith('backend/src/main/resources/static/'):
            continue
        if target == 'backend/pom.original.xml':
            target = 'backend/pom.xml'
        result[target] = digest
    return result

try:
    index_path = ROOT / 'verification/R43-EVIDENCE.json'
    index = load(index_path)
    report['indexSha256'] = sha(index_path)
    for family in ['reports', 'artifacts', 'files', 'protected']:
        assert len({x['path'] for x in index[family]}) == len(index[family]), family
        for item in index[family]:
            verify(item)
    current = index['accessibilityRound']
    verify(current['previousIndex'])
    old = load(ROOT / current['previousIndex']['path'])
    for family in ['reports', 'artifacts', 'protected']:
        now = {x['path']: x['sha256'] for x in index[family]}
        for item in old[family]:
            assert now[item['path']] == item['sha256'], item['path']
    assert current['previousBuild'] == old['currentBuild']
    assert index['stage2'] == index['stage3'] == 'open' and index['stage4'] == 'not-started'
    assert current['concurrency'] == 1 and not current['qualityStageClosed']
    assert not current['independentHumanAcceptance']
    check('All indexed hashes and retained historical evidence',
          counts={k: len(index[k]) for k in ['reports', 'artifacts', 'files', 'protected']})

    build, live, exported, runtime = [load(ROOT / x['path']) for x in current['reports']]
    for item in current['reports']:
        verify(item)
    assert all(r['status'] == 'passed' for r in [build, live, exported, runtime])
    hashes(build['frontendInputs'])
    production = source_map(build)
    hashes(production)
    previous_java = build['backendTestEvidence']
    verify({'path': previous_java['report'], 'sha256': previous_java['sha256']})
    inherited = load(ROOT / previous_java['report'])
    assert source_map(inherited) == production
    assert build['frontendInputsUnchanged'] and build['sourceCopyUnchanged']
    assert build['protectedBuildsUnchanged'] and build['officialDataUnchanged']
    assert build['exitStatus'] == 0
    check('Production sources match the fresh build and exact inherited Java inputs',
          frontendInputs=len(build['frontendInputs']), backendInputs=len(production))

    ft = load(ROOT / build['runDir'] / 'frontend-tests.json')
    assert ft['numTotalTests'] == ft['numPassedTests'] == 1662
    assert ft['numFailedTests'] == 0 and len(ft['testResults']) == 72
    assert all(x['status'] == 'passed' for x in ft['testResults'])
    hashes(current['testHashesAfterRun'])
    totals = dict.fromkeys(['tests', 'failures', 'errors', 'skipped'], 0)
    for suite in inherited['suites']:
        verify(suite)
        xml = ET.parse(ROOT / suite['file']).getroot()
        for key in totals:
            value = int(xml.attrib.get(key, 0))
            assert value == suite[key]
            totals[key] += value
    assert totals == previous_java['totals'] == {'tests': 1253, 'failures': 0, 'errors': 0, 'skipped': 0}
    worker_ref = index['sourceCorrespondence']['currentWorkerReport']
    verify(worker_ref)
    worker = load(ROOT / worker_ref['path'])
    hashes(worker['sourceHashes'])
    assert worker['status'] == 'passed' and worker['sourcesUnchanged']
    verify(worker['junit'])
    wx = ET.parse(ROOT / worker['junit']['path']).getroot()
    suites = [wx] if wx.tag == 'testsuite' else list(wx.iter('testsuite'))
    wt = {k: sum(int(x.attrib.get(k, 0)) for x in suites) for k in totals}
    assert wt == worker['totals'] == {'tests': 2424, 'failures': 0, 'errors': 0, 'skipped': 0}
    assert index['counts']['frontend']['rerun'] and not index['counts']['backend']['rerun']
    assert not index['counts']['worker']['rerun']
    check('Actual frontend report and inherited Java/Worker XML totals', frontend=1662,
          frontendFiles=72, backendInherited=1253, workerInherited=2424,
          frontendTestHashesRecordedAfterRun=True)

    for ui, count in [(live, 17), (exported, 6)]:
        assert len(ui['checks']) == count and all(c['passed'] for c in ui['checks'])
        assert ui['pageErrors'] == []
        for key in ['protectedUnchanged']:
            assert all(ui[key].values())
        for key in ['workerSourcesUnchanged', 'workerBytecodeUnchanged', 'frontendSourcesUnchanged']:
            assert ui[key] is True
        hashes(ui['frontendSources'])
        hashes(ui['workerSources'])
        hashes(ui['workerBytecodeAfter'])
        for item in ui['screenshots']:
            verify(item)
        started = {e['generation'] for e in ui['lifecycle'] if e['event'] == 'started'}
        stopped = {e['generation'] for e in ui['lifecycle'] if e['event'] == 'stopped' and e['remaining'] == []}
        assert started == stopped and started == {1, 2}
        assert ui['build']['jarSha256'] == build['webJar']['sha256']
    assert len(runtime['checks']) == 9 and all(c['passed'] for c in runtime['checks'])
    assert runtime['portReleased'] and runtime['sourcesUnchanged'] and runtime['legacyJarUnchanged']
    assert all(runtime['protectedUnchanged'].values()) and all(x['stopped'] for x in runtime['cleanup'])
    check('Fresh headless checks, lifecycle cleanup and source protection', keyboardUI=17, exportRestart=6, launcher=9)

    selected = load(ROOT / 'releases/current-web-build.json')
    assert selected == runtime['build']
    assert selected['sha256'] == build['webJar']['sha256']
    verify({'path': selected['jar'], 'sha256': selected['sha256']})
    verify(build['webJar'])
    actual_static = []
    with zipfile.ZipFile(ROOT / selected['jar']) as archive:
        for name in sorted(archive.namelist()):
            if name.startswith('BOOT-INF/classes/static/') and not name.endswith('/'):
                digest = hashlib.sha256(archive.read(name)).hexdigest()
                snapshot = ROOT / build['runDir'] / 'source/backend/src/main/resources' / name.removeprefix('BOOT-INF/classes/')
                assert sha(snapshot) == digest
                actual_static.append({'entry': name, 'sha256': digest})
    assert actual_static == index['sourceCorrespondence']['embeddedStatic']
    baseline = load(ROOT / current['sourceBefore']['path'])
    for folder, expected in baseline['protected'].items():
        assert manifest(ROOT / folder) == expected, folder
    check('Selected release embeds the verified static resources; three official directories preserved', staticFiles=len(actual_static))

    kr = [x['result'] for x in exported['checks']]
    refs = [kr[0]['original'], kr[4]['editedExport'], kr[5]['replay']]
    arrays = []
    for ref in refs:
        verify(ref)
        with Image.open(ROOT / ref['file']) as image:
            assert image.size == (1200, 800)
            arrays.append(np.asarray(image.convert('RGBA')).copy())
    a, b, c = arrays
    changed = np.any(a != b, axis=2)
    visible = int(np.count_nonzero(changed & (a[:, :, 3] > 0)))
    alpha = int(np.count_nonzero(a[:, :, 3] != b[:, :, 3]))
    replay = int(np.count_nonzero(np.any(b != c, axis=2)))
    assert visible == kr[4]['visibleChangedPixels'] == 367580
    assert alpha == kr[4]['alphaChangedPixels'] == 0
    assert replay == kr[5]['changedPixels'] == 0
    assert kr[2]['versionsBefore'] == 1 and kr[2]['versionsAfter'] == 2
    assert kr[2]['duplicateShortcutWrites'] == [] and kr[1]['frameUnchanged']
    check('Independent decoded pixel comparison', visibleChangedPixels=visible,
          alphaChangedPixels=alpha, restartChangedPixels=replay)

    db_source = ROOT / exported['runDir'] / 'data/app.db'
    copies = RUN / 'database-copy'
    copies.mkdir()
    db_inputs = []
    for suffix in ['', '-wal', '-shm']:
        origin = db_source.with_name('app.db' + suffix)
        if origin.exists():
            db_inputs.append({'path': origin.relative_to(ROOT).as_posix(), 'sha256': sha(origin)})
            shutil.copyfile(origin, copies / origin.name)
    db = sqlite3.connect((copies / 'app.db').as_uri() + '?mode=ro', uri=True)
    try:
        pid = kr[0]['photoId']
        revision = db.execute('SELECT current_revision_id FROM photo_asset WHERE id=?', (pid,)).fetchone()[0]
        count = db.execute('SELECT count(*) FROM edit_revision WHERE photo_id=?', (pid,)).fetchone()[0]
        recipe = json.loads(db.execute('SELECT recipe_json FROM edit_revision WHERE id=?', (revision,)).fetchone()[0])
        assert revision == kr[2]['savedRevision'] == kr[5]['savedRevision']
        assert count == 2 and recipe['colorNodes'][0]['params']['exposureEv'] == .4
        assert db.execute('PRAGMA integrity_check').fetchall() == [('ok',)]
    finally:
        db.close()
    for item in db_inputs:
        verify(item)
    check('Independent saved database snapshot including WAL', revisionCount=count,
          exposureEv=.4, inputs=db_inputs)

    observation = load(ROOT / current['visualObservation']['path'])
    assert observation['observer'] == 'agent' and not observation['independentHumanAcceptance'] and not observation['stageClosure']
    verify(observation['sourceReport'])
    assert len(observation['viewedImages']) == 3
    for item in observation['viewedImages']:
        verify(item)
    docs = load(ROOT / current['docSnapshot']['path'])
    assert len(docs) == 9
    for item in docs:
        verify({'path': item['snapshot'], 'sha256': item['sha256']})
    docs = [item for item in docs if item['path'].endswith('.md')]
    assert len(docs) == 8
    for item in docs:
        text = (ROOT / item['path']).read_text('utf8')
        assert '当前进度 R43：编辑器键盘导航与焦点恢复（2026-12-01）' in text
        assert '阶段2–3仍开放，阶段4未开始' in text
        assert 'JPEG' in text
    for attempt in current['retainedAttempts']:
        verify(attempt)
    check('Documents preserve open stage gates, old attempts and agent-only observation limits', docs=8, observedImages=3)
    report['status'] = 'passed'
except BaseException as exc:
    report.update(status='failed', error={'type': type(exc).__name__, 'message': str(exc)})
    raise
finally:
    report['finishedAt'] = datetime.now(timezone.utc).isoformat()
    (RUN / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
    print(json.dumps({'report': (RUN / 'report.json').relative_to(ROOT).as_posix(), **report}, ensure_ascii=False))
