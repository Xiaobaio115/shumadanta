"""Fetch licensed R23 acceptance samples, one bounded HTTP range at a time.

No concurrent downloads. Every chunk must match its Content-Range and the stable
ETag/size from HEAD. A completed file is published only after its length and any
publisher SHA-256 match. Materials are not included in product release files.
"""
import argparse, hashlib, json, os, re, shutil, subprocess, time
from pathlib import Path
import requests
ROOT = Path(__file__).resolve().parent.parent
SOURCES = ROOT / 'verification/r23-sources'
DEST = ROOT / 'verification/r23-samples'

def digest(path):
    with path.open('rb') as f: return hashlib.file_digest(f, 'sha256').hexdigest()

def download(source):
    target = DEST / source['filename']
    part = target.with_suffix(target.suffix + '.part')
    state = part.with_suffix(part.suffix + '.json')
    with requests.head(source['downloadUrl'], timeout=(12, 20), allow_redirects=True) as response:
        response.raise_for_status()
        url = response.url
        total = int(response.headers['Content-Length'])
        etag = response.headers.get('ETag')
    if not 0 < total <= 100 * 1024**2: raise ValueError('Invalid source length')
    if not etag: raise ValueError('Source has no stable ETag')
    if source.get('expectedBytes') is not None and total != source['expectedBytes']:
        raise ValueError('Source length differs from reviewed provenance')
    if source.get('etag') is not None and etag != source['etag']:
        raise ValueError('Source ETag differs from reviewed provenance')
    identity = {'url': url, 'bytes': total, 'etag': etag}
    if target.exists() and target.stat().st_size == total:
        if source.get('expectedSha256') and digest(target) != source['expectedSha256']:
            raise ValueError('Completed file publisher SHA-256 mismatch')
        old = json.loads((DEST/'manifest.json').read_text(encoding='utf-8')) if (DEST/'manifest.json').exists() else {'samples':[]}
        known = next((s for s in old['samples'] if s['filename']==source['filename'] and s.get('status')=='downloaded'), None)
        if source.get('expectedSha256') or (known and known['sha256']==digest(target)):
            return target, identity
    # A previous incomplete fetch can be resumed with a known publisher hash.
    if target.exists() and target.stat().st_size < total and source.get('expectedSha256') and not part.exists():
        target.replace(part)
    if part.exists() and part.stat().st_size:
        trusted = (state.exists() and json.loads(state.read_text(encoding='utf-8')) == identity) or bool(source.get('expectedSha256'))
        if not trusted: part.rename(part.with_name(part.name + '.unverified-' + str(time.time_ns())))
    state.write_text(json.dumps(identity, indent=2), encoding='utf-8')
    start = part.stat().st_size if part.exists() else 0
    if start > total: raise ValueError('Partial file exceeds source')
    chunk_file = DEST / (source['filename'] + '.chunk')
    header_file = DEST / (source['filename'] + '.headers')
    while start < total:
        end = min(total - 1, start + 1048576 - 1)
        for attempt in range(3):
            command = [shutil.which('curl.exe') or 'curl', '--silent', '--show-error', '--location', '--fail',
                       '--connect-timeout', '12', '--max-time', '120', '--header', 'If-Match: ' + etag,
                       '--range', f'{start}-{end}', '--dump-header', str(header_file), '--output', str(chunk_file), url]
            result = subprocess.run(command, capture_output=True, timeout=125,
                                    creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            headers = header_file.read_text(encoding='latin-1') if header_file.exists() else ''
            expected = f'bytes {start}-{end}/{total}'
            ranges = re.findall(r'^Content-Range:\s*([^\r\n]+)', headers, re.I | re.M)
            if result.returncode == 0 and ranges and ranges[-1].strip()==expected and chunk_file.stat().st_size == end-start+1:
                break
            if attempt == 2: raise RuntimeError(f'Range failed: {start}-{end}; code={result.returncode}; {result.stderr.decode(errors="replace")[:160]}')
        with part.open('ab') as output, chunk_file.open('rb') as chunk:
            shutil.copyfileobj(chunk, output); output.flush(); os.fsync(output.fileno())
        start = end+1
        print(f'{source["filename"]}: {start}/{total} ({100*start/total:.1f}%)', flush=True)
    assert part.stat().st_size == total
    if source.get('expectedSha256') and digest(part) != source['expectedSha256']: raise ValueError('Publisher SHA-256 mismatch')
    part.replace(target)
    return target, identity

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--only',nargs='*');args=parser.parse_args()
    DEST.mkdir(parents=True,exist_ok=True)
    sources=json.loads((SOURCES/'selected-sources.json').read_text(encoding='utf-8'))
    if args.only and set(args.only)-{item['filename'] for item in sources}:
        parser.error('Unknown source filename')
    report_path=DEST/'manifest.json'
    report=json.loads(report_path.read_text(encoding='utf-8')) if report_path.exists() else {'purpose':'Local acceptance only; not bundled in product; no endorsement or identity recognition.','samples':[]}
    failed=False
    for source in sources:
        if args.only and source['filename'] not in args.only: continue
        entry=dict(source)
        try:
            target,identity=download(source)
            entry.update(status='downloaded',bytes=target.stat().st_size,sha256=digest(target),localPath=target.relative_to(ROOT).as_posix(),downloadIdentity=identity,sourceEvidenceSha256=digest(SOURCES/source['sourceEvidence']))
            print('VERIFIED',source['filename'],entry['sha256'],flush=True)
        except Exception as error:
            entry.update(status='failed',error=str(error));failed=True;print('FAILED',source['filename'],str(error),flush=True)
        report['samples']=[s for s in report['samples'] if s['filename']!=source['filename']]+[entry]
        report_path.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    if failed:raise SystemExit(1)
if __name__=='__main__':main()
