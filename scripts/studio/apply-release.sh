#!/usr/bin/env bash
# Invoked on the owner's VPS with verified binaries, under the existing release lock.
set -Eeuo pipefail
umask 077
source_id="$1"; previous="$2"; stage="$3"; mode="${4:-full}"
[[ "$mode" = full || "$mode" = worker ]]
[[ "$(id -u)" = 0 && "$source_id" =~ ^[a-f0-9]{40}$ && "$previous" =~ ^[a-f0-9]{40}$ && "$stage" = "/var/tmp/vernatun-studio-$source_id-"* ]]
exec 8>/run/lock/vernatun-studio-install.lock
flock -n 8
cd "$stage"
sha256sum --check checksums
[[ "$(readlink -f /opt/content-factory/current)" = "/opt/content-factory/releases/$previous" ]]
systemctl is-active --quiet content-factory.service
install -d -m 0755 /opt/vernatun-media /opt/vernatun-media/worker /opt/vernatun-media/worker/releases /opt/vernatun-media/models
release=/opt/vernatun-media/worker/releases/$source_id
link=/opt/vernatun-media/worker/current
unit=/etc/systemd/system/vernatun-content-worker.service
worker_env=/etc/vernatun-content-worker.env
web_env=/etc/content-factory/app.env
saved="/opt/content-factory/backups/studio-$source_id-$(date -u +%Y%m%dT%H%M%S)"
install -d -m 0700 "$saved"
test -f "$web_env" && test ! -L "$web_env"
if [[ "$mode" = full ]]; then cp -p -- "$web_env" "$saved/web.env"; fi
if [[ "$mode" = full ]]; then
  python3 - "$saved" <<'STUDIO_SNAPSHOT'
import pathlib, sqlite3, sys
from contextlib import closing
database = pathlib.Path("/var/lib/vernatun-content/web/studio.sqlite3")
dest = pathlib.Path(sys.argv[1]) / "studio-sqlite"
if database.exists() or database.is_symlink():
    if database.resolve(strict=True) != database or not database.is_file():
        raise SystemExit("Unexpected Studio database location")
    dest.mkdir(mode=0o700, exist_ok=True)
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as source:
        with closing(sqlite3.connect(dest / database.name)) as snapshot:
            source.backup(snapshot, pages=256)
            if snapshot.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
                raise SystemExit("Studio SQLite snapshot failed integrity check")
STUDIO_SNAPSHOT
fi
old_worker=""
if [[ -L "$link" ]]; then old_worker="$(readlink -f "$link")"; fi
[[ ! -e "$link" || ( -L "$link" && "$old_worker" = /opt/vernatun-media/worker/releases/* ) ]]
for item in "$unit" "$worker_env"; do if [[ -f "$item" ]]; then cp -p -- "$item" "$saved/"; else [[ ! -e "$item" && ! -L "$item" ]]; fi; done
prior_active=0; prior_enabled=0
if systemctl is-active --quiet vernatun-content-worker.service; then prior_active=1; fi
if systemctl is-enabled --quiet vernatun-content-worker.service; then prior_enabled=1; fi
rollback() {
  rc=$?; trap - ERR; set +e
  systemctl stop vernatun-content-worker.service
  if [[ "$prior_enabled" = 0 ]]; then systemctl disable vernatun-content-worker.service; fi
  if [[ "$mode" = full ]]; then cp -p -- "$saved/web.env" "$web_env"; fi
  if [[ -e "$saved/vernatun-content-worker.service" ]]; then cp -p "$saved/vernatun-content-worker.service" "$unit"; else rm -f "$unit"; fi
  if [[ -e "$saved/vernatun-content-worker.env" ]]; then cp -p "$saved/vernatun-content-worker.env" "$worker_env"; else rm -f "$worker_env"; fi
  if [[ -n "$old_worker" && -d "$old_worker" ]]; then ln -sfnT "$old_worker" "$link"; elif [[ -L "$link" && "$(readlink -f "$link")" = "$release" ]]; then rm "$link"; fi
  systemctl daemon-reload
  if [[ "$prior_active" = 1 ]]; then systemctl start vernatun-content-worker.service; fi
  if [[ "$mode" = worker ]]; then exit "$rc"; fi
  current="$(readlink -f /opt/content-factory/current)"
  if [[ "$current" = "/opt/content-factory/releases/$source_id" ]]; then ln -s "/opt/content-factory/releases/$previous" "/opt/content-factory/.studio-rollback-$source_id" && mv -Tf "/opt/content-factory/.studio-rollback-$source_id" /opt/content-factory/current; fi
  systemctl restart content-factory.service
  systemctl is-active --quiet content-factory.service && [[ "$(readlink -f /opt/content-factory/current)" = "/opt/content-factory/releases/$previous" ]] && echo STUDIO_PREVIOUS_RELEASE_RESTORED
  exit "$rc"
}
trap rollback ERR
# Extract only archives assembled from trusted code in the build step.
[[ ! -e "$release" && ! -L "$release" ]]
mkdir -m 0755 "$release"
tar --no-same-owner -xf worker.tar.gz -C "$release"
chmod -R u=rwX,go=rX "$release"
ln -sfnT "$release" "$link.next" && mv -Tf "$link.next" "$link"
bash "$link/shared/studio-worker/deploy/install.sh" content-factory
if ! runuser -u vernatun-worker -- test -r "$link/shared/studio-worker/doctor.py"; then
  namei -l "$link/shared/studio-worker/doctor.py"
  echo "STUDIO_WORKER_CODE_NOT_READABLE"; false
fi
if [[ "$mode" = full ]]; then usermod -a -G vernatun-studio content-factory; fi
# Keep the existing bot's executable immutable and its independent credentials private.
codex_path=''
for exe in /usr/local/bin/codex /usr/bin/codex /opt/vernatun-announce/runtime/node_modules/.bin/codex; do
  if runuser -u vernatun-worker -- test -x "$exe"; then codex_path="$exe"; break; fi
done
if [[ -z "$codex_path" ]]; then
  # The bot runtime may be private even though the installed vendor binary is public software.
  # Reuse only the root-owned executable; never link or read the bot account's home.
  mkdir -p /opt/vernatun-media/bin
  for native in /opt/vernatun-announce/runtime/node_modules/@openai/codex*/vendor/x86_64-unknown-linux-musl/codex/codex /opt/vernatun-announce/runtime/node_modules/@openai/codex/node_modules/@openai/codex*/vendor/x86_64-unknown-linux-musl/codex/codex; do
    if [[ -f "$native" && ! -L "$native" && "$(stat -c '%u' "$native")" = 0 && "$(stat -c '%a' "$native")" = 755 ]]; then
      target="/opt/vernatun-media/bin/codex-$source_id"
      if [[ ! -e "$target" ]]; then ln -- "$native" "$target"; fi
      runuser -u vernatun-worker -- "$target" --version
      codex_path="$target"; break
    fi
  done
  [[ -n "$codex_path" ]] || { echo 'STUDIO_CODEX_UNAVAILABLE: install Codex CLI for vernatun-worker'; false; }
fi
if [[ ! -e "$worker_env" ]]; then
  printf 'STUDIO_CODEX_BIN=%s\nSTUDIO_CODEX_PROXY=http://127.0.0.1:10809\n' "$codex_path" > "$worker_env"
fi
# Mount only the already-verified, offline inference kit. Keep originals and existing models.
kit=/opt/vernatun-media/asr
if [[ -f "$stage/asr-installed.sha256" ]]; then
  [[ -d "$kit" && ! -L "$kit" ]]
  (cd "$kit" && sha256sum --check "$stage/asr-installed.sha256")
elif [[ ! -d "$kit" ]]; then
  newkit="$(mktemp -d /opt/vernatun-media/.whisper.XXXXXX)"
  tar --no-same-owner -xzf asr.tar.gz -C "$newkit"
  (cd "$newkit" && sha256sum --check SHA256SUMS)
  chmod -R u=rwX,go=rX "$newkit"
  mv -T "$newkit" "$kit"
fi
(cd "$kit" && sha256sum --check SHA256SUMS)
"$kit/whisper-cli" --help >/dev/null 2>&1
cleanup_asr() {
  if [[ "${speech_test:-}" = "$stage"/asr-smoke.?????? && -d "$speech_test" && ! -L "$speech_test" ]]; then
    rm -rf -- "$speech_test"
  fi
}
trap cleanup_asr EXIT
speech_test="$(mktemp -d "$stage/asr-smoke.XXXXXX")"
ffmpeg -nostdin -v error -i "$kit/SMOKE-RU.ogg" -ar 16000 -ac 1 -c:a pcm_s16le "$speech_test/fixture.wav"
nice -n 10 "$kit/whisper-cli" -m "$kit/models/ggml-small-q5_1.bin" -f "$speech_test/fixture.wav" -l ru -t 1 -otxt -osrt -of "$speech_test/test" > "$speech_test/engine.log" 2>&1
python3 - "$speech_test" <<'VERIFY_SPEECH'
from pathlib import Path
import sys
p=Path(sys.argv[1]); t=(p/"test.txt").read_text().lower()
assert all(w in t for w in ("добрый вечер","в клубе","проверка звука","завершена"))
assert "-->" in (p/"test.srt").read_text()
print("STUDIO_VPS_RUSSIAN_ASR_OK")
VERIFY_SPEECH
rm -rf -- "$speech_test"
# The font archive is created only on the delivering runner, after public build artifacts.
install -d -m 0755 /opt/vernatun-media/fonts
tar --no-same-owner -xzf brand-fonts.tar.gz -C /opt/vernatun-media/fonts
chmod 0755 /opt/vernatun-media/fonts
find /opt/vernatun-media/fonts -maxdepth 1 -type f -name '*.otf' -exec chmod 0644 {} +
install -m 0644 "$release/shared/brand/fonts/Glanz.otf" /opt/vernatun-media/fonts/Glanz.otf
install -m 0644 "$release/веб/public/fonts/noto-sans-armenian.woff2" /opt/vernatun-media/fonts/NotoSansArmenian.woff2
bash "$release/shared/studio-worker/deploy/build-design-samples.sh" /opt/vernatun-media/fonts "$release/shared/brand/fonts"
# Render and decode the private installed typefaces as the actual worker before switching the website.
(
  cd "$link/shared/studio-media"
  tests=(test_media.StudioMediaTest.test_rendered_caption_roles_fonts_and_entrances)
  # Resume can install an older worker archive using today's worker-only adapter.
  if [[ "$mode" = full ]] || grep -Eq '^[[:space:]]+def test_(selected_hook_color_size_duration_and_optional_take|rendered_animation_directions_and_shapes)\(' test_media.py; then
    tests+=(test_media.StudioMediaTest.test_selected_hook_color_size_duration_and_optional_take
      test_media.StudioMediaTest.test_rendered_animation_directions_and_shapes)
  fi
  runuser -u vernatun-worker -- env -i PATH=/usr/bin:/bin LANG=C.UTF-8 HOME=/tmp \
    STUDIO_VERIFY_INSTALLED_DESIGN_FONTS=1 python3 -B -m unittest "${tests[@]}"
)
echo STUDIO_VPS_TEXT_DESIGN_FRAMES_OK
if [[ "$mode" = worker ]]; then
  systemctl enable --now vernatun-content-worker.service
  systemctl is-active --quiet vernatun-content-worker.service
  runuser -u vernatun-worker -- env CODEX_HOME=/var/lib/vernatun-worker-private/codex STUDIO_CODEX_BIN="$codex_path" STUDIO_CODEX_PROXY=http://127.0.0.1:10809 python3 -B "$link/shared/studio-worker/doctor.py"
  systemctl is-active --quiet vernatun-content-worker.service
  [[ "$(readlink -f /opt/content-factory/current)" = "/opt/content-factory/releases/$previous" ]]
  echo STUDIO_WORKER_PROVISIONED_WEB_UNCHANGED
  trap - ERR
  exit 0
fi
# New values are written only on the host. Keep pre-existing owner credentials.
python3 - "$web_env" <<'PY'
import os,pathlib,secrets,sys,tempfile
p=pathlib.Path(sys.argv[1])
old=p.read_bytes(); lines=old.decode().splitlines()
settings={'VERNATUN_PUBLIC_DEVELOPMENT':'1','GROWTH_ALLOWED_ORIGIN':'https://content.vernatunspeakclub.com','GROWTH_ADMIN_SECRET':secrets.token_urlsafe(40),'STUDIO_PRODUCTION_ROOT':'/var/lib/vernatun-content','STUDIO_REPO_ROOT':'/opt/vernatun-media/worker/current','STUDIO_ALLOWED_ORIGIN':'https://content.vernatunspeakclub.com','STUDIO_MIN_FREE_BYTES':'805306368','STUDIO_ADMIN_SECRET':secrets.token_urlsafe(40)}
# Empty placeholder lines are common on installations that previously ran a read-only Plan.
required_growth = {'GROWTH_ALLOWED_ORIGIN','GROWTH_ADMIN_SECRET'}
def placeholder(line):
 key, sep, value = line.partition('=')
 return sep and key in required_growth and not value.strip().strip("'\"")
lines = [line for line in lines if not placeholder(line)]
existing={line.split('=',1)[0] for line in lines if '=' in line}
append=''.join(k+'='+v+'\n' for k,v in settings.items() if k not in existing)
if append:
 fd,tmp=tempfile.mkstemp(dir=p.parent)
 with os.fdopen(fd,'wb') as f:
  st=p.stat();os.fchown(f.fileno(),st.st_uid,st.st_gid);os.fchmod(f.fileno(),st.st_mode & 0o777);f.write(('\n'.join(lines)+'\n'+append).encode());f.flush();os.fsync(f.fileno())
 os.replace(tmp,p)
PY
# The existing web release adapter checks service identity, backs up live data,
# swaps the immutable release and verifies public health. It rolls back on failure.
revision="$(python3 -c 'import json;print(json.load(open("dataset.json"))["revision"])')"
snapshot_mode=full
if [[ -e runtime-snapshot-mode ]]; then
  [[ "$mode" = full && -f asr-installed.sha256 && ! -L runtime-snapshot-mode ]]
  [[ "$(stat -c '%u:%a' runtime-snapshot-mode)" = 0:600 && "$(cat runtime-snapshot-mode)" = "$previous" ]]
  snapshot_mode=stream
  if [[ -e verified-archive-mode ]]; then
    [[ -f verified-archive-mode && ! -L verified-archive-mode ]]
    [[ "$(stat -c '%u:%a' verified-archive-mode)" = 0:600 && "$(cat verified-archive-mode)" = "$previous" ]]
    snapshot_mode=verified
  fi
fi
bash web-release.sh "$source_id" "$stage/app.tar.gz" "$revision" "$snapshot_mode"
# Persist all owner and hidden URLs on the new web release before the first scheduled search.
python3 "$release/scripts/studio/seed-pilot.py" --library-only
systemctl enable --now vernatun-content-worker.service
systemctl restart vernatun-content-worker.service
systemctl is-active --quiet vernatun-content-worker.service
curl -fsS --max-time 30 https://content.vernatunspeakclub.com/api/studio-production/session | python3 -c 'import sys,json;x=json.load(sys.stdin);assert x.get("configured") is True and x.get("authenticated") is False'
curl -fsS --max-time 30 https://content.vernatunspeakclub.com/studio/custom-reels -o /dev/null
[[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 30 https://content.vernatunspeakclub.com/api/studio-production/cards)" = 401 ]]
if [[ -f "$stage/asr-installed.sha256" ]]; then
  # Public route checks are read-only. Read complete responses before testing
  # markers so curl is never SIGPIPE'd by an early grep match.
  origin=https://content.vernatunspeakclub.com
  curl -fsS --max-time 30 "$origin/plan" | python3 -c 'import sys; assert "data-testid=\"content-plan\"" in sys.stdin.read()'
  curl -fsS --max-time 30 "$origin/growth" | python3 -c 'import sys; page=sys.stdin.read(); assert "growth-center-funnel" in page and "growth-dynamics" in page and "growth-kanban" not in page'
  # A short-lived planner lock or gateway restart can coincide with the first public request.
  # Validate the complete successful response and emit only predefined failure codes on expiry.
  python3 - "$origin/api/growth-workspace/analytics" <<'VERIFY_ANALYTICS'
import json, sys, time
from urllib.error import HTTPError, URLError
from urllib.request import urlopen
allowed = {"analytics_unavailable", "analytics_busy", "workspace_busy", "storage_not_configured",
           "analytics_storage_unavailable", "analytics_catalog_unavailable", "analytics_workspace_unavailable"}
for attempt in range(1, 6):
    try:
        with urlopen(sys.argv[1], timeout=12) as response:
            if not isinstance(json.load(response)["counts"], dict):
                raise ValueError("unexpected report")
        print("STUDIO_ANALYTICS_OK", attempt, flush=True)
        break
    except HTTPError as error:
        try:
            detail = json.loads(error.read(512)).get("error")
        except (ValueError, UnicodeError, AttributeError):
            detail = None
        print("STUDIO_ANALYTICS_HTTP", error.code, detail if detail in allowed else "unknown", flush=True)
        if error.code not in (409, 502, 503, 504):
            raise SystemExit("STUDIO_ANALYTICS_FAILED")
    except (TimeoutError, URLError):
        print("STUDIO_ANALYTICS_CONNECTION_UNAVAILABLE", flush=True)
    if attempt == 5:
        raise SystemExit("STUDIO_ANALYTICS_FAILED")
    time.sleep(2)
VERIFY_ANALYTICS
  [[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 30 "$origin/api/studio-production/prototypes")" = 401 ]]
  echo STUDIO_PLAN_GROWTH_PROTOTYPES_OK
fi
registration_gateway="$release/shared/growth-registration-calendar/install.sh"
if [[ -f "$registration_gateway" ]]; then
  curl -fsS --max-time 30 https://content.vernatunspeakclub.com/growth | python3 -c 'import sys; assert "growth-meeting-registrations" in sys.stdin.read()'
  [[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 30 https://content.vernatunspeakclub.com/api/growth-workspace/meeting-registrations)" = 401 ]]
fi
systemctl is-active --quiet vernatun-content-worker.service
# Apply the export schedule only after checks on the new web release pass.
if [[ -f "$registration_gateway" ]]; then bash "$registration_gateway"; fi
echo 'STUDIO_WEB_WORKER_RELEASE_OK'
trap - ERR
runuser -u vernatun-worker -- env CODEX_HOME=/var/lib/vernatun-worker-private/codex STUDIO_CODEX_BIN="$codex_path" STUDIO_CODEX_PROXY=http://127.0.0.1:10809 python3 -B "$link/shared/studio-worker/doctor.py"
# A failed optional brief creation is actionable and does not roll back a healthy release.
python3 "$release/scripts/studio/seed-pilot.py"
trap - ERR
