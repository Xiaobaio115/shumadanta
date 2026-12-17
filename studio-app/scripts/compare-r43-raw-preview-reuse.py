"""Compare old and new isolated web runs using decoded pixels and actual worker attempts."""
import argparse
import hashlib
import json
import sqlite3
from contextlib import closing
from pathlib import Path

from PIL import Image


def inspect(report_path):
    report = json.loads(report_path.read_bytes())
    assert report['status'] == 'passed' and all(step['passed'] for step in report['checks'])
    directory = report_path.parent
    db_path = directory / 'data/app.db'
    with closing(sqlite3.connect(db_path.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        db.row_factory = sqlite3.Row
        rows = db.execute('''SELECT j.revision_id, j.request_json, a.id, b.storage_key, t.metrics_json
            FROM job j JOIN artifact a ON a.job_id=j.id AND a.role='PREVIEW'
            JOIN file_blob b ON b.id=a.blob_id JOIN job_attempt t ON t.id=a.attempt_id
            WHERE j.type='PREVIEW' AND j.state='SUCCEEDED' ORDER BY j.created_at''').fetchall()
        attempts = db.execute("SELECT COUNT(*) FROM job_attempt t JOIN job j ON j.id=t.job_id WHERE j.type='PREVIEW'").fetchone()[0]
        photo = db.execute('SELECT current_revision_id FROM photo_asset').fetchall()
        versions = db.execute('SELECT id FROM edit_revision ORDER BY seq').fetchall()
        assert len(photo) == 1 and len(versions) == 2 and photo[0][0] == versions[-1][0]
    previews = []
    for row in rows:
        req = json.loads(row['request_json'])
        metrics = json.loads(row['metrics_json'])
        assert req['previewQuality'] == metrics['effectivePreviewQuality'] == 'EXACT'
        assert req['maxEdge'] == 1600
        previews.append(dict(id=row['id'], draft='draftHash' in req, revision=row['revision_id'],
                             renderKey=req['renderKey'], renderMs=metrics['renderMs'],
                             pixels=pixels(directory / 'data' / row['storage_key'])))
    return dict(report=str(report_path), attempts=attempts, previews=previews,
                neutral=pixels(directory/'neutral.png'), edited=pixels(directory/'edited.png'),
                draftMs=report['checks'][1]['result']['timeToPreviewMs'], saved=report['checks'][2]['result'])


def pixels(path):
    with Image.open(path) as im:
        assert im.mode == 'RGB' and im.info.get('icc_profile')
        digest = hashlib.sha256()
        for top in range(0, im.height, 128):
            digest.update(im.crop((0, top, im.width, min(top+128, im.height))).tobytes())
        return dict(width=im.width, height=im.height, rgbSha256=digest.hexdigest())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('before', type=Path)
    parser.add_argument('after', type=Path)
    args = parser.parse_args()
    before, after = inspect(args.before), inspect(args.after)
    old = before['previews']
    assert len(old) == 2 and before['attempts'] == 2 and [p['draft'] for p in old] == [True, False]
    assert old[0]['revision'] != old[1]['revision'] and old[0]['renderKey'] == old[1]['renderKey']
    current = [p for p in after['previews'] if p['draft'] or p['revision'] == after['saved']['revisionId']]
    assert len(current) == 1 and current[0]['draft']
    # Reload may independently request the unedited source for the before/after comparison.
    assert after['attempts'] == len(after['previews'])
    assert current[0]['id'] == after['saved']['previewArtifact'] and after['saved']['restoredAfterReload']
    assert current[0]['pixels'] == old[0]['pixels'] == old[1]['pixels']
    assert before['neutral'] == after['neutral'] and before['edited'] == after['edited']
    with (args.after.parent/'reuse-comparison.json').open('x', encoding='utf8') as fp:
        json.dump(dict(status='passed', before=before, after=after), fp, ensure_ascii=False, indent=2)
