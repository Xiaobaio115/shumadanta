"""Read-only preservation check for the R10 application update (schema remains v3)."""
import argparse
import hashlib
import json
from pathlib import Path
import sqlite3

app = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('phase', choices=['before', 'after'])
args = parser.parse_args()
tables = ['project', 'photo_asset', 'edit_revision', 'photo_organization',
          'import_group', 'photo_import_source', 'export_batch', 'export_item',
          'culling_run', 'culling_run_item']
with sqlite3.connect((app / 'data/app.db').resolve().as_uri() + '?mode=ro', uri=True) as db:
    db.execute('BEGIN')
    record = {'databaseVersion': db.execute('SELECT MAX(version) FROM schema_version').fetchone()[0], 'tables': {}}
    for table in tables:
        rows = db.execute('SELECT * FROM ' + table + ' ORDER BY 1').fetchall()
        payload = json.dumps(rows, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')
        record['tables'][table] = {'rows': len(rows), 'sha256': hashlib.sha256(payload).hexdigest()}
    record['integrity'] = db.execute('PRAGMA integrity_check').fetchone()[0]
    record['foreignKeyErrors'] = len(db.execute('PRAGMA foreign_key_check').fetchall())
record['originals'] = {p.relative_to(app / 'data').as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
                       for p in sorted((app / 'data/originals').rglob('*')) if p.is_file()}
assert record['databaseVersion'] == 3 and record['integrity'] == 'ok' and record['foreignKeyErrors'] == 0
if args.phase == 'after':
    before = json.loads((app / 'verification/r10-user-data-before.json').read_text(encoding='utf-8'))
    record['userCatalogUnchanged'] = record['tables'] == before['tables']
    record['originalsUnchanged'] = record['originals'] == before['originals']
    record['migrationVersion'] = {'before': before['databaseVersion'], 'after': record['databaseVersion']}
    assert record['userCatalogUnchanged'] and record['originalsUnchanged'], 'Investigate changed user work before claiming preservation'
(app / ('verification/r10-user-data-' + args.phase + '.json')).write_text(json.dumps(record, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
print(json.dumps(record, ensure_ascii=True))

