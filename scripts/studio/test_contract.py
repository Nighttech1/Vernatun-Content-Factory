"""Read the production web contract from a clean Git tree, never from the VPS."""
import hashlib
import subprocess

PATHS = ('shared/', 'projects/vernatun/', 'веб/public/', 'веб/prisma/', 'веб/scripts/',
         'scripts/studio/', 'веб/app/api/')


def contract(ref):
    raw = subprocess.check_output(['git', 'ls-tree', '-rz', ref, '--', *PATHS])
    blobs = {}
    for entry in raw.split(b'\0'):
        if not entry:
            continue
        meta, path = entry.split(b'\t', 1)
        mode, kind, oid = meta.split()
        if kind != b'blob' or mode not in (b'100644', b'100755'):
            raise ValueError('Unexpected git entry')
        blobs[path.decode()] = oid.decode()
    # Production branch overlay from prepare-release.py (only locked paths).
    for name in ('glanz-italic.woff2', 'glanz.woff2'):
        blobs.pop('веб/public/fonts/' + name, None)
    blobs['веб/scripts/test-growth-model.ts'] = '81511b3a36ea749fe39a42aa2bda889db644cd30'
    lines = sorted(k + ':' + v + '\n' for k, v in blobs.items())
    if len(lines) < 700:
        raise ValueError('Incomplete checkout')
    return len(lines), hashlib.sha256(''.join(lines).encode()).hexdigest()
