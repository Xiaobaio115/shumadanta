"""Inspect actual downloaded ZIP bytes against the registered batch. No extraction."""
import hashlib
import json
from pathlib import Path, PurePosixPath
import sys
import zipfile


def verify(evidence):
    info = json.loads(Path(evidence).read_text(encoding='utf-8'))
    batch = info['batch']
    with zipfile.ZipFile(info['file']) as archive:
        assert archive.testzip() is None
        names = archive.namelist()
        assert len(names) == len(set(n.casefold() for n in names))
        assert 'manifest.json' in names
        for name in names:
            assert not PurePosixPath(name).is_absolute()
            assert PurePosixPath(name).name == name and name not in ('.', '..')
            assert not any(c in name for c in ('/', '\\', ':', '\x00'))
        manifest = json.loads(archive.read('manifest.json'))
        assert manifest['schemaVersion'] == 1
        assert manifest['batchId'] == batch['id']
        assert manifest['createdAt'] == batch['createdAt']
        assert len(manifest['items']) == len(batch['items'])
        expected = {i['photoId']: i for i in batch['items']}
        assert set(expected) == {i['photoId'] for i in manifest['items']}
        successes = []
        for item in manifest['items']:
            original = expected[item['photoId']]
            assert item['revisionId'] == original['revisionId']
            assert item['state'] == original['state']
            assert set(item) <= {'photoId','revisionId','outputName','state','sha256','size','errorCode'}
            if item['state'] == 'SUCCEEDED':
                artifact = next(a for a in original['artifacts'] if a['role'] == 'EXPORT')
                raw = archive.read(item['outputName'])
                assert hashlib.sha256(raw).hexdigest() == item['sha256'] == artifact['sha256']
                assert len(raw) == item['size'] == artifact['size']
                successes.append({'name': item['outputName'], 'sha256': artifact['sha256'], 'size': len(raw)})
            else:
                assert item['outputName'] not in names
        assert len(names) == len(successes) + 1
        assert successes
        return {'status':'passed', 'batchId':batch['id'], 'items':len(expected), 'archived':successes, 'states':[i['state'] for i in manifest['items']]}

if __name__ == '__main__':
    print(json.dumps(verify(sys.argv[1]), ensure_ascii=True))
