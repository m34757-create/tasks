#!/usr/bin/env python3
"""Package app source for the private Drive-backed manual snapshot feature."""
import argparse
import hashlib
import json
import pathlib
import subprocess
import zipfile
from datetime import datetime, timezone

ROOT = pathlib.Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--version', default='1.4.0')
args = parser.parse_args()

# Generated archives and private/runtime state never enter the source bundle.
allowed_roots = {'js', 'icons', 'apps-script', 'backup', 'scripts', 'tests'}
allowed_files = {'index.html', 'style.css', 'sw.js', 'manifest.webmanifest', 'README.md', '.nojekyll', '.gitignore'}
excluded = {'backup/tasks-source.json', 'backup/tasks-source.zip'}
tracked = subprocess.check_output(
    ['git', 'ls-files', '--cached', '--others', '--exclude-standard', '-z'], cwd=ROOT
).decode().split('\0')
paths = []
for name in sorted(set(tracked)):
    p = pathlib.PurePosixPath(name)
    if not name or name in excluded or p.suffix.lower() == '.zip':
        continue
    if name not in allowed_files and (not p.parts or p.parts[0] not in allowed_roots):
        continue
    full = ROOT / p
    if full.is_symlink() or not full.is_file() or any(x in {'.git', '__pycache__', 'node_modules'} for x in p.parts):
        continue
    paths.append(name)

required = {'index.html', 'js/app.js', 'js/manual-backup.js', 'apps-script/Code.gs', 'apps-script/TasksWorkspace.gs'}
missing = required - set(paths)
if missing:
    raise SystemExit('Missing required source files: ' + ', '.join(sorted(missing)))

contents = {name: (ROOT / name).read_bytes() for name in paths}
files = [{'path':name, 'size':len(data), 'sha256':hashlib.sha256(data).hexdigest()}
         for name, data in contents.items()]
fingerprint = hashlib.sha256(json.dumps(files, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()
created = datetime.now(timezone.utc).replace(microsecond=0)
source_manifest = {'format':'tasks-source-files-v1', 'version':args.version,
                   'revision':'source-' + fingerprint, 'createdAt':created.isoformat().replace('+00:00', 'Z'), 'files':files}
contents['SOURCE-MANIFEST.json'] = (json.dumps(source_manifest, indent=2) + '\n').encode()

archive = ROOT / 'backup/tasks-source.zip'
with zipfile.ZipFile(archive, 'w', compression=zipfile.ZIP_STORED, allowZip64=False) as z:
    for name, data in contents.items():
        info = zipfile.ZipInfo(name, created.timetuple()[:6])
        info.compress_type = zipfile.ZIP_STORED
        info.external_attr = (0o100755 if name.endswith('.command') else 0o100644) << 16
        z.writestr(info, data)
with zipfile.ZipFile(archive) as z:
    bad = z.testzip()
    if bad:
        raise SystemExit('Invalid packaged member: ' + bad)
data = archive.read_bytes()
metadata = {k:source_manifest[k] for k in ('version','revision','createdAt')}
metadata.update({'format':'tasks-source-v1', 'size':len(data), 'sha256':hashlib.sha256(data).hexdigest(), 'fileCount':len(contents)})
(ROOT / 'backup/tasks-source.json').write_text(json.dumps(metadata, indent=2) + '\n')
print(json.dumps({'version':args.version, 'files':len(contents), 'size':len(data), 'sha256':metadata['sha256']}))
