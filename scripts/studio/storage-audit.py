"""Read-only footprint of this deployment; do not enumerate files inside live application data."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

def size(p):
    return int(subprocess.check_output(["du", "-sx", "-B1", "--", str(p)]).split()[0])

def digest(p):
    h = hashlib.sha256()
    with p.open("rb") as src:
        while buf := src.read(4*1024**2):
            h.update(buf)
    return h.hexdigest()

base = Path("/opt/content-factory")
for parent in (base, base/"backups", base/"releases", Path("/opt/vernatun-media/worker/releases")):
    for item in sorted(parent.iterdir()):
        if item.is_symlink():
            continue
        info = {"parent": str(parent), "entry": item.name, "bytes": size(item)}
        if parent == base/"backups" and item.is_dir():
            info["items"] = [{"name": c.name, "bytes": size(c), **({"sha256":digest(c)} if c.name in {"previous-release.tar.gz","runtime-live-copy.tar.gz"} and c.is_file() and not c.is_symlink() else {})} for c in sorted(item.iterdir()) if re.fullmatch(r"[a-zA-Z0-9._-]{1,100}",c.name)]
        print("CF_SPACE",json.dumps(info),flush=True)
for parent in (Path("/tmp"),Path("/var/tmp")):
    for item in parent.iterdir():
        if re.fullmatch(r"(?:vernatun-studio-|vernatun-worker-code[.]|content-factory-)[\w.-]+",item.name) and not item.is_symlink():
            print("CF_SPACE_TEMP", str(item), size(item), flush=True)
