"""Real camera RAW acceptance through the shipped Web API, without a GUI.

Sources remain local and are not bundled. A 20-file mixed batch deliberately
contains derived JPEG/PNG fixtures and one corrupt RAW; these are not counted as
independent camera samples. Report every resource override and source hash.
"""
from __future__ import annotations
import argparse, copy, hashlib, json, os, shutil, socket, sqlite3, subprocess, time, traceback, uuid
from contextlib import ExitStack
from datetime import datetime
from io import BytesIO
from pathlib import Path
import numpy as np
import requests
from PIL import Image, ImageCms, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
API = 'http://127.0.0.1:8080/api/v1'
FLAGS = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
TERMINAL = {'SUCCEEDED', 'FAILED', 'CANCELLED'}


def sha(path):
    with Path(path).open('rb') as handle:
        return hashlib.file_digest(handle, 'sha256').hexdigest()


def fingerprint(directory):
    return {p.relative_to(directory).as_posix(): sha(p) for p in sorted(directory.rglob('*')) if p.is_file()} if directory.exists() else {}


def free_port():
    with socket.socket() as sock:
        try:
            sock.bind(('127.0.0.1', 8080))
            return True
        except OSError:
            return False


class Acceptance:
    def __init__(self, args):
        self.args = args
        manifest = json.loads((ROOT/'verification/r23-samples/manifest.json').read_text(encoding='utf-8'))
        self.sources = [s for s in manifest['samples'] if s['status'] == 'downloaded' and
                        Path(s['filename']).suffix.lower() in {'.nef', '.cr2', '.arw', '.raf', '.dng'} and
                        (not args.only or s['filename'] in args.only)]
        if not self.sources:
            raise RuntimeError('No completed RAW samples')
        for s in self.sources:
            assert sha(ROOT/s['localPath']) == s['sha256'], 'Source manifest mismatch'
        self.run = ROOT/'.run'/('r23-raw-'+datetime.now().strftime('%Y%m%d-%H%M%S'))
        (self.run/'data').mkdir(parents=True, exist_ok=False)
        self.report_path = ROOT/'verification'/args.report_name
        self.session = requests.Session()
        self.launcher = self.log = None
        self.user_data_before = fingerprint(ROOT/'data')
        self.report = {'startedAt': datetime.now().astimezone().isoformat(timespec='seconds'),
                       'status': 'running', 'runDirectory': self.run.relative_to(ROOT).as_posix(),
                       'resourceOverrides': {'STUDIO_WORKER_MEMORY_MB': 2048, **({'STUDIO_MAX_PIXELS': args.max_pixels} if args.max_pixels else {})},
                       'scope': 'Concrete camera samples only; no all-camera, portrait-quality or stage-completion claim',
                       'samples': [], 'checks': [], 'jobs': [], 'runtimeFileHashes': {}}
        runtime = [ROOT/'backend/target/studio-backend-0.1.0.jar']
        runtime += list((ROOT/'worker/studio_worker').rglob('*.py'))
        runtime += list((ROOT/'frontend/dist').rglob('*'))
        self.report['runtimeFileHashes'] = {p.relative_to(ROOT).as_posix(): sha(p) for p in runtime if p.is_file()}

    def record(self, name, details=None):
        self.report['checks'].append({'name': name, 'passed': True, 'details': details})
        self.flush()
        print('通过 · '+name, flush=True)

    def flush(self):
        self.report_path.write_text(json.dumps(self.report, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')

    def api(self, path, method='GET', **kwargs):
        response = self.session.request(method, API+path, timeout=180, **kwargs)
        try:
            payload = response.json()
        except ValueError:
            raise RuntimeError(f'{method} {path}: HTTP {response.status_code}, non-JSON response') from None
        if not response.ok:
            raise RuntimeError(f'{method} {path}: HTTP {response.status_code}: {payload}')
        return payload['data']

    def wait(self, fn, timeout=300):
        deadline = time.monotonic()+timeout
        while time.monotonic() < deadline:
            if self.launcher and self.launcher.poll() is not None:
                raise RuntimeError('Launcher exited; inspect launcher.log')
            result = fn()
            if result:
                return result
            time.sleep(.4)
        raise TimeoutError('Acceptance condition timed out')

    def start(self):
        if not free_port():
            raise RuntimeError('8080 occupied; existing service will not be touched')
        self.log = open(self.run/'launcher.log', 'ab', buffering=0)
        env = {**os.environ, 'STUDIO_DATA_DIR': str(self.run/'data'), 'STUDIO_WORKER_MEMORY_MB': '2048',
               'OMP_NUM_THREADS': '4', 'OPENBLAS_NUM_THREADS': '1'}
        for key in ('STUDIO_MAX_PIXELS', 'STUDIO_MAX_FILE_MB', 'STUDIO_JOB_TIMEOUT_SECONDS'):
            env.pop(key, None)
        if self.args.max_pixels:
            env['STUDIO_MAX_PIXELS'] = str(self.args.max_pixels)
        self.launcher = subprocess.Popen([shutil.which('node') or 'node', str(ROOT/'scripts/start.mjs')],
                                         cwd=ROOT, env=env, stdout=self.log, stderr=self.log, creationflags=FLAGS)
        def healthy():
            try:
                response = requests.get(API+'/system/health', timeout=2)
                if response.ok and response.json()['data'].get('workerOnline'):
                    return response.json()['data']
            except (requests.ConnectionError, requests.Timeout):
                pass
        health = self.wait(healthy, 150)
        self.session.headers['X-Studio-Nonce'] = self.api('/system/bootstrap')['nonce']
        return health

    def stop(self):
        if self.launcher is not None:
            if self.launcher.poll() is None:
                result = subprocess.run(['taskkill', '/PID', str(self.launcher.pid), '/T', '/F'],
                                        capture_output=True, timeout=20, creationflags=FLAGS)
                if result.returncode and self.launcher.poll() is None:
                    raise RuntimeError('Could not stop owned launcher')
            self.launcher.wait(timeout=20)
            self.launcher = None
            deadline = time.monotonic()+20
            while not free_port() and time.monotonic() < deadline:
                time.sleep(.2)
            if not free_port():
                raise RuntimeError('Owned service did not release 8080')
        if self.log:
            self.log.close()
            self.log = None

    def job(self, job_id, expected='SUCCEEDED'):
        job = self.wait(lambda: (lambda j: j if j['state'] in TERMINAL else None)(self.api('/jobs/'+job_id)), 420)
        with sqlite3.connect((self.run/'data/app.db').as_uri()+'?mode=ro', uri=True) as db:
            metrics = [json.loads(row[0] or '{}') for row in db.execute('SELECT metrics_json FROM job_attempt WHERE job_id=?', (job_id,))]
        self.report['jobs'].append({'id': job_id, 'state': job['state'], 'errorCode': job.get('errorCode'), 'metrics': metrics})
        assert job['state'] == expected, f'Unexpected job result: {job}'
        for metric in metrics:
            assert metric.get('peakRssBytes', 0) <= 2048*1024**2, 'Worker exceeded 2 GiB budget'
        return job, metrics[-1] if metrics else {}

    def artifact(self, job, role, name):
        item = next((a for a in job.get('artifacts', []) if a['role'] == role), None)
        assert item, f'Missing {role} artifact'
        response = self.session.get(f'{API}/artifacts/{item["id"]}/content', timeout=120)
        response.raise_for_status()
        path = self.run/name
        path.write_bytes(response.content)
        assert sha(path) == item['sha256'] and path.stat().st_size == item['size']
        with Image.open(path) as image:
            image.load()
            assert image.size == (item['width'], item['height'])
            assert image.info.get('icc_profile'), 'Missing sRGB profile'
            profile = ImageCms.ImageCmsProfile(BytesIO(image.info['icc_profile']))
            assert 'srgb' in ImageCms.getProfileDescription(profile).lower()
            info = {'sha256': sha(path), 'size': list(image.size), 'format': image.format,
                    'pixelSha256': hashlib.sha256(image.convert('RGB').tobytes()).hexdigest(),
                    'icc': ImageCms.getProfileDescription(profile).strip(), 'path': path.relative_to(ROOT).as_posix()}
        return path, info

    def preview(self, photo, revision, quality, name):
        ticket = self.api(f'/photos/{photo}/previews', 'POST', json={'revisionId': revision, 'maxEdge': 1200, 'previewQuality': quality})
        job, metrics = self.job(ticket['jobId'])
        path, info = self.artifact(job, 'PREVIEW', name)
        info['metrics'] = metrics
        return path, info

    def export(self, project, items):
        return self.api('/export-batches', 'POST', headers={'Idempotency-Key': str(uuid.uuid4())},
                        json={'projectId': project, 'items': items, 'options': {'format': 'PNG', 'quality': 95}})

    def save(self, photo, recipe, label):
        return self.api(f'/photos/{photo["id"]}/revisions', 'POST', headers={'If-Match': str(photo['version'])},
                        json={'parentId': photo['currentRevisionId'], 'recipe': recipe, 'label': label})['photo']

    def move(self, photo, revision):
        return self.api(f'/photos/{photo["id"]}/current-revision', 'PUT', headers={'If-Match': str(photo['version'])},
                        json={'revisionId': revision})['photo']

    def import_files(self, project, files):
        with ExitStack() as stack:
            parts = [('files', (p.name, stack.enter_context(p.open('rb')), 'application/octet-stream')) for p in files]
            return self.api(f'/projects/{project}/imports', 'POST', files=parts, headers={'Idempotency-Key': str(uuid.uuid4())})

    def oracle(self, source, exported):
        # Independent direct LibRaw decode and IEC sRGB transfer. No production
        # renderer/recipe code is imported. LibRaw itself is a shared dependency.
        import rawpy
        with rawpy.imread(str(source)) as raw:
            sensor = {'width': raw.sizes.raw_width, 'height': raw.sizes.raw_height, 'flip': raw.sizes.flip}
            try:
                thumb = raw.extract_thumb()
                thumbnail = list(Image.open(BytesIO(thumb.data)).size) if isinstance(thumb.data, bytes) else [thumb.data.shape[1], thumb.data.shape[0]]
            except rawpy.LibRawError:
                thumbnail = None
            linear = raw.postprocess(use_camera_wb=True, use_auto_wb=False, no_auto_bright=True,
                                     output_color=rawpy.ColorSpace.sRGB, output_bps=16, gamma=(1, 1), bright=1.0,
                                     highlight_mode=rawpy.HighlightMode.Clip)
        with Image.open(exported) as image:
            assert image.size == (linear.shape[1], linear.shape[0]), 'Full RAW output size/orientation mismatch'
            maximum = 0
            error_total = 0
            for top in range(0, image.height, 128):
                bottom = min(top+128, image.height)
                x = linear[top:bottom].astype(np.float64)/65535
                encoded = np.where(x <= .0031308, 12.92*x, 1.055*np.power(x, 1/2.4)-.055)
                expected = np.rint(np.clip(encoded, 0, 1)*255).astype(np.int16)
                actual = np.asarray(image.crop((0, top, image.width, bottom)).convert('RGB'), dtype=np.int16)
                diff = np.abs(actual-expected)
                maximum = max(maximum, int(diff.max()))
                error_total += int(diff.sum())
            mean = error_total/linear.size
        assert maximum <= 1 and mean < .01, f'Independent RAW oracle mismatch: {maximum}, {mean}'
        return {'sensor': sensor, 'embeddedThumbnailSize': thumbnail, 'directDecodeSize': [linear.shape[1], linear.shape[0]],
                'maxChannelError': maximum, 'meanChannelError': mean, 'rawpy': rawpy.__version__,
                'libraw': list(rawpy.libraw_version), 'sharedDependency': 'LibRaw; validates pipeline wiring, not an external color ground truth'}

    def run_checks(self):
        self.record('隔离后台 Web 服务与真实 CPU Worker 就绪', self.start())
        saved_samples = []
        for source in self.sources:
            path = ROOT/source['localPath']
            name = path.stem
            project = self.api('/projects', 'POST', json={'name': 'R23 RAW '+name})['id']
            imported = self.import_files(project, [path])
            ingest, _ = self.job(imported['ingestJobIds'][0])
            photo = self.api('/photos/'+imported['photoIds'][0])
            assert photo['importState'] == 'READY' and photo['isRaw'] is True
            meta = photo['metadata']
            assert meta['format'] == 'RAW' and meta['colorPolicy'] == 'camera-wb-linear-srgb16'
            original_id = photo['currentRevisionId']
            base_batch = self.export(project, [{'photoId': photo['id'], 'revisionId': original_id}])
            base_job, _ = self.job(base_batch['items'][0]['jobId'])
            baseline, base_info = self.artifact(base_job, 'EXPORT', name+'-baseline.png')
            oracle = self.oracle(path, baseline)
            assert base_info['size'] == [photo['width'], photo['height']] == oracle['directDecodeSize']
            exact, exact_info = self.preview(photo['id'], original_id, 'EXACT', name+'-exact.jpg')
            fast, fast_info = self.preview(photo['id'], original_id, 'FAST', name+'-fast.jpg')
            assert exact_info['pixelSha256'] == fast_info['pixelSha256'], 'RAW FAST must use exact pipeline'
            assert max(exact_info['size']) == 1200
            for info in (exact_info, fast_info):
                metric = info['metrics']
                assert metric['effectivePreviewQuality'] == 'EXACT'
                assert [metric['workingWidth'], metric['workingHeight']] == base_info['size']
            self.record('完整 RAW 解码、方向、独立像素核对与精确预览：'+source['filename'], oracle)
            recipe = copy.deepcopy(photo['currentRevision']['recipe'])
            recipe['colorNodes'] = [{'id': 'r23-exposure', 'kind': 'BASIC_COLOR', 'version': 1, 'enabled': True,
                                     'params': {'exposureEv': .5, 'temperatureOffset': 0, 'tint': 0, 'contrast': 0,
                                                'highlights': 0, 'shadows': 0, 'saturation': 0}}]
            edited = self.save(photo, recipe, 'R23 RAW 曝光 +0.5')
            revision = edited['currentRevisionId']
            edited_preview, edited_info = self.preview(photo['id'], revision, 'EXACT', name+'-edited.jpg')
            with Image.open(exact) as a, Image.open(edited_preview) as b:
                diff = np.asarray(b, dtype=np.int16)-np.asarray(a, dtype=np.int16)
                mean_change = float(diff.mean())
                assert mean_change > 1 and float(np.mean(np.any(diff != 0, axis=2))) > .1, 'Exposure adjustment did not change pixels'
            # Create a frozen batch, then restore the live photo immediately.
            frozen = self.export(project, [{'photoId': photo['id'], 'revisionId': revision}])
            restored = self.move(edited, original_id)
            export_job, _ = self.job(frozen['items'][0]['jobId'])
            exported, export_info = self.artifact(export_job, 'EXPORT', name+'-edited-export.png')
            assert export_info['size'] == base_info['size'] and export_info['format'] == 'PNG'
            with Image.open(baseline) as a, Image.open(exported) as b:
                a.thumbnail((800, 800)); b.thumbnail((800, 800))
                assert float((np.asarray(b, dtype=np.int16)-np.asarray(a, dtype=np.int16)).mean()) > 1
            restore_path, restore_info = self.preview(photo['id'], restored['currentRevisionId'], 'EXACT', name+'-restored.jpg')
            assert restore_info['pixelSha256'] == exact_info['pixelSha256']
            self.move(restored, revision)
            assert sha(path) == source['sha256']
            item = {'source': source, 'metadata': meta, 'baselineExport': base_info, 'oracle': oracle,
                    'exactPreview': exact_info, 'fastPreview': fast_info, 'editedPreview': edited_info,
                    'editedExport': export_info, 'meanPreviewChannelIncrease': mean_change,
                    'photoId': photo['id'], 'projectId': project, 'revisionId': revision, 'sourceUnchanged': True}
            self.report['samples'].append(item)
            saved_samples.append(item)
            self.record('曝光、历史恢复、冻结导出与原图保持：'+source['filename'])
        self.mixed_batch(saved_samples[0])
        self.stop()
        self.record('停止后端口释放', {'port': 8080})
        self.start()
        for item in saved_samples:
            photo = self.api('/photos/'+item['photoId'])
            assert photo['currentRevisionId'] == item['revisionId']
            revisions = self.api(f'/photos/{photo["id"]}/revisions')['items']
            assert len(revisions) == 2
            path, info = self.preview(photo['id'], item['revisionId'], 'EXACT', item['source']['id']+'-restart.jpg')
            assert info['pixelSha256'] == item['editedPreview']['pixelSha256']
        self.record('重启后历史保留、预览像素逐字节一致', {'samples': len(saved_samples)})

    def mixed_batch(self, sample):
        fixtures = self.run/'mixed'
        fixtures.mkdir()
        raw = ROOT/sample['source']['localPath']
        files = [raw]
        with Image.open(ROOT/sample['exactPreview']['path']) as image:
            image = image.convert('RGB')
            image.thumbnail((320, 320))
            for i in range(18):
                frame = image.copy()
                ImageDraw.Draw(frame).rectangle((i*2, 0, i*2+12, 12), fill=(i*12, 40, 80))
                path = fixtures/(f'derived-{i:02d}'+('.jpg' if i%2 else '.png'))
                frame.save(path)
                files.append(path)
        broken = fixtures/'corrupt.nef'
        broken.write_bytes(b'R23 intentionally invalid camera RAW\x00')
        files.append(broken)
        before = {str(p): sha(p) for p in files}
        project = self.api('/projects', 'POST', json={'name': 'R23 20-file mixed batch'})['id']
        imported = self.import_files(project, files)
        assert len(imported['photoIds']) == 20 and len(imported['ingestJobIds']) == 20
        ready = []
        for path, photo_id, job_id in zip(files, imported['photoIds'], imported['ingestJobIds']):
            job, _ = self.job(job_id, 'FAILED' if path == broken else 'SUCCEEDED')
            photo = self.api('/photos/'+photo_id)
            if path == broken:
                assert photo['importState'] == 'FAILED' and job['errorCode'] == 'RAW_DECODE_FAILED'
                assert not photo.get('previewArtifactId')
                self.report['corruptRaw'] = {'errorCode': job['errorCode'], 'state': photo['importState']}
            else:
                assert photo['importState'] == 'READY'
                ready.append({'photoId': photo_id, 'revisionId': photo['currentRevisionId']})
        batch = self.export(project, ready)
        assert len(batch['items']) == 19
        for i, item in enumerate(batch['items']):
            job, _ = self.job(item['jobId'])
            _, info = self.artifact(job, 'EXPORT', f'mixed-export-{i:02d}.png')
            assert info['format'] == 'PNG'
        assert all(sha(Path(p)) == value for p, value in before.items())
        self.report['mixedBatch'] = {'total': 20, 'realRaw': 1, 'derivedJpeg': 9, 'derivedPng': 9,
                                     'intentionallyCorruptRaw': 1, 'ready': 19, 'failedAsExpected': 1,
                                     'exported': 19, 'originalsUnchanged': True,
                                     'independentSourcePhotographs': 1, 'batchId': batch['id']}
        self.record('20 文件混合导入、坏 RAW 隔离、19 张批量导出', self.report['mixedBatch'])

    def execute(self):
        try:
            self.run_checks()
            self.report['status'] = 'passed'
        except Exception as error:
            self.report.update(status='failed', error=str(error), traceback=traceback.format_exc())
        finally:
            try:
                self.stop()
                self.report['cleanup'] = {'ownedServicesStopped': True, 'port8080Free': free_port()}
            except Exception as error:
                self.report.update(status='failed', cleanupError=str(error))
            unchanged = fingerprint(ROOT/'data') == self.user_data_before
            self.report['userDataUnchanged'] = unchanged
            if not unchanged:
                self.report.update(status='failed', isolationError='User data changed')
            self.report['finishedAt'] = datetime.now().astimezone().isoformat(timespec='seconds')
            self.flush()
        print('R23 RAW acceptance: '+self.report['status'], flush=True)
        if self.report['status'] != 'passed':
            raise SystemExit(self.report.get('error', self.report.get('cleanupError', 'Acceptance failed')))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--only', nargs='*')
    parser.add_argument('--max-pixels', type=int)
    parser.add_argument('--report-name', default='r23-raw-acceptance.json')
    args = parser.parse_args()
    if Path(args.report_name).name != args.report_name or not args.report_name.endswith('.json'):
        parser.error('--report-name must be a JSON filename')
    Acceptance(args).execute()
