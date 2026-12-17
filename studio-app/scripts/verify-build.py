"""Verify the production JAR contains the exact built frontend and passing Java tests."""
from pathlib import Path
import argparse
import hashlib
import json
import xml.etree.ElementTree as ET
import zipfile

parser = argparse.ArgumentParser()
parser.add_argument('--release', choices=['r1','r2','r3','r4','r5','r6','r7','r8','r9','r10','r11'], default='r1')
release = parser.parse_args().release
app = Path(__file__).resolve().parents[1]
jar = app / 'backend/target/studio-backend-0.1.0.jar'
files = sorted(p for p in (app / 'frontend/dist').rglob('*') if p.is_file())
assert files and (app / 'frontend/dist/index.html').is_file()
with zipfile.ZipFile(jar) as archive:
    for file in files:
        relative = file.relative_to(app / 'frontend/dist').as_posix()
        assert archive.read('BOOT-INF/classes/static/' + relative) == file.read_bytes(), relative
counts = dict(tests=0, failures=0, errors=0, skipped=0)
suites = []
for report in sorted((app / 'backend/target/surefire-reports').glob('TEST-*.xml')):
    suite = ET.parse(report).getroot()
    suites.append(suite.attrib['name'])
    for key in counts:
        counts[key] += int(suite.attrib.get(key, '0'))
assert counts['tests'] > 0 and counts['failures'] == counts['errors'] == counts['skipped'] == 0
result = {'status':'passed', 'jarSha256':hashlib.sha256(jar.read_bytes()).hexdigest(),
          'embeddedFrontendFiles':[p.relative_to(app / 'frontend/dist').as_posix() for p in files],
          'java':counts, 'javaSuites':suites}
(app / f'verification/{release}-build.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(json.dumps(result,ensure_ascii=True))
