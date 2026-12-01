#!/usr/bin/env bash
# Install the official portable Python bundle only after exercising it in the worker's offline namespace.
set -Eeuo pipefail
umask 022
stage="$1"
digest="$2"
version="$3"
[[ "$(id -u)" = 0 && "$stage" =~ ^/var/tmp/vernatun-worker-code\.[a-zA-Z0-9]+$ && "$digest" =~ ^[a-f0-9]{64}$ && "$version" =~ ^[0-9]{4}\.[0-9]{2}\.[0-9]{2}$ ]]
[[ "$(df -PB1 /usr/local/bin | awk 'NR==2{print $4}')" -ge 889192448 ]]
(cd "$stage" && printf '%s  yt-dlp\n' "$digest" | sha256sum --check)
candidate="$(mktemp /usr/local/bin/.vernatun-yt-dlp.XXXXXX)"
trap 'rm -f -- "$candidate"' EXIT
install -o root -g root -m 0755 "$stage/yt-dlp" "$candidate"
if old="$(command -v yt-dlp)"; then
  # Never replace another project's independently installed executable.
  [[ "$(sha256sum "$old" | cut -d' ' -f1)" = "$digest" ]]
fi
runuser -u vernatun-worker -- /usr/bin/python3 -B - "$candidate" "$version" <<'TEST'
from pathlib import Path
import hashlib,subprocess,sys,tempfile
base=Path("/opt/vernatun-media/worker/current").resolve(strict=True)
sys.path.insert(0,str(base/"shared/studio-worker"))
from production import sandbox
with tempfile.TemporaryDirectory(dir="/var/lib/vernatun-worker-private/attempts") as tmp:
    work=Path(tmp)
    out=work/"output"
    out.mkdir()
    ns=sandbox(work)
    command=[*ns,sys.argv[1],"--ignore-config","--no-plugin-dirs","--no-cache-dir"]
    def run(args):
        return subprocess.check_output(args,stderr=subprocess.STDOUT,timeout=30,text=True)
    version=run([*command,"--version"]).strip()
    assert version==sys.argv[2],version
    available={line.lower() for line in run([*command,"--list-extractors"]).splitlines()}
    assert {"youtube","instagram","tiktok"}.issubset(available)
    source=out/"source.mp4"
    dest=out/"retrieved.mp4"
    run([*ns,"/usr/bin/ffmpeg","-v","error","-f","lavfi","-i","color=c=blue:s=160x90:r=10","-t","0.5","-c:v","libx264","-threads","1",str(source)])
    # --enable-file-urls applies only to this offline fixture, not to the real reference downloader.
    run([*command,"--enable-file-urls","-f","b","-o",str(dest),"--",source.as_uri()])
    assert source.stat().st_size>0 and hashlib.sha256(source.read_bytes()).digest()==hashlib.sha256(dest.read_bytes()).digest()
    print("STUDIO_YT_DLP_OFFLINE_MEDIA_SHA_OK",version,source.stat().st_size)
TEST
if [[ -z "${old:-}" ]]; then ln -T "$candidate" /usr/local/bin/yt-dlp; fi
runuser -u vernatun-worker -- yt-dlp --ignore-config --no-plugin-dirs --version
