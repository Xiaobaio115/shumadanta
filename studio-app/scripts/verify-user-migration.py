"""Record and check unchanged user catalog across schema migration; never writes the database."""
import argparse
import hashlib
import json
from pathlib import Path
import sqlite3
app = Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser()
parser.add_argument('phase',choices=['before','after'])
args=parser.parse_args()
connection=sqlite3.connect('file:'+str((app/'data/app.db').resolve().as_posix())+'?mode=ro',uri=True)
# Runtime attempt states can change at restart. Only persistent user work is compared.
tables=['project','photo_asset','edit_revision','photo_organization','import_group','photo_import_source','export_batch','export_item']
record={'databaseVersion':connection.execute('SELECT MAX(version) FROM schema_version').fetchone()[0], 'tables':{}}
for table in tables:
    rows=connection.execute('SELECT * FROM '+table+' ORDER BY 1').fetchall()
    canonical=json.dumps(rows,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode('utf-8')
    record['tables'][table]={'rows':len(rows),'sha256':hashlib.sha256(canonical).hexdigest()}
record['integrity']=connection.execute('PRAGMA integrity_check').fetchone()[0]
record['foreignKeyErrors']=len(connection.execute('PRAGMA foreign_key_check').fetchall())
connection.close()
target=app/'verification'/('r2-user-data-'+args.phase+'.json')
if args.phase=='after':
    before=json.loads((app/'verification/r2-user-data-before.json').read_text(encoding='utf-8'))
    record['userCatalogUnchanged']=record['tables']==before['tables']
    record['migrationVersion']={'before':before['databaseVersion'],'after':record['databaseVersion']}
    assert record['databaseVersion']==3
    assert record['userCatalogUnchanged'], 'Catalog changed across migration; investigate before asserting preservation'
    matching_backups=[]
    for backup in sorted((app/'data/backups').glob('pre-v3-*.db')):
        with sqlite3.connect('file:'+backup.resolve().as_posix()+'?mode=ro',uri=True) as saved:
            if saved.execute('SELECT MAX(version) FROM schema_version').fetchone()[0] != before['databaseVersion']:
                continue
            snapshot={}
            for table in tables:
                rows=saved.execute('SELECT * FROM '+table+' ORDER BY 1').fetchall()
                canonical=json.dumps(rows,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode('utf-8')
                snapshot[table]={'rows':len(rows),'sha256':hashlib.sha256(canonical).hexdigest()}
            if snapshot==before['tables']:
                assert saved.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
                assert not saved.execute('PRAGMA foreign_key_check').fetchall()
                matching_backups.append(backup.relative_to(app).as_posix())
    assert matching_backups, 'No valid pre-v3 backup matching the user catalog before upgrade'
    record['verifiedPreV3Backups']=matching_backups
assert record['integrity']=='ok' and record['foreignKeyErrors']==0
target.write_text(json.dumps(record,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(json.dumps(record,ensure_ascii=True))
