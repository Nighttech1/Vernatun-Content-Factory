#!/usr/bin/env bash
# Check the installed store, model and renderer with disposable synthetic footage.
set -euo pipefail
umask 077
test "$(id -u)" = 0
mode=${1:-live}
[[ "$mode" = offline || "$mode" = live || "$mode" = vision ]]
systemctl is-active --quiet vernatun-content-worker.service
worker=$(readlink -e /opt/vernatun-media/worker/current)
web=$(readlink -e /opt/content-factory/current)
[[ "$worker" = /opt/vernatun-media/worker/releases/* && "$web" = /opt/content-factory/releases/* ]]
stage=$(mktemp -d /run/vernatun-mixed-check.XXXXXXXX)
attempt=''
cleanup() {
  rm -rf -- "$stage"
  if [[ -n "$attempt" ]]; then rm -rf -- "$attempt"; fi
}
trap cleanup EXIT
attempt=$(mktemp -d /var/lib/vernatun-worker-private/attempts/mixed-check.XXXXXXXX)
chown vernatun-worker:vernatun-studio "$attempt"
chgrp vernatun-studio "$stage"
chmod 0750 "$stage"
if [[ "$mode" != vision ]]; then
  test -r "$worker/shared/studio-worker/test_drive_files.py"
  test -r /opt/vernatun-media/asr/SMOKE-RU.ogg
  install -m 0444 "$web/scripts/studio-production-store.py" "$web/scripts/studio_reel_story.py" "$stage/"
fi
isolation=(--property="ReadWritePaths=$attempt /var/lib/vernatun-worker-private/codex")
limit=600
if [[ "$mode" = offline ]]; then
  isolation=(--property="ReadWritePaths=$attempt" --property=PrivateNetwork=true
             --property="InaccessiblePaths=/var/lib/vernatun-worker-private/codex -/var/lib/vernatun-worker-private/drive"
             --setenv=STUDIO_CODEX_BIN=/bin/false)
elif [[ "$mode" = vision ]]; then
  limit=165
fi
echo "STUDIO_MIXED_STAGE service_start mode=$mode"

# The store and queue use a temporary root. The service has no access to live content.
systemd-run --quiet --wait --pipe --collect \
  --property=User=vernatun-worker --property=Group=vernatun-studio \
  --property=UMask=0077 --property=NoNewPrivileges=true --property=PrivateTmp=true \
  --property=PrivateDevices=true --property=ProtectHome=true --property=ProtectSystem=strict \
  --property=ProtectKernelTunables=true --property=ProtectKernelModules=true \
  --property=ProtectControlGroups=true --property=ProtectClock=true --property=LockPersonality=true \
  --property=CapabilityBoundingSet= --property=AmbientCapabilities= \
  --property=InaccessiblePaths=/var/lib/vernatun-content \
  "${isolation[@]}" \
  --property=CPUQuota=125% --property=MemoryHigh=700M --property=MemoryMax=950M \
  --property=TasksMax=96 --property=LimitNOFILE=2048 --property=LimitCORE=0 \
  --property=Nice=10 --property="RuntimeMaxSec=$limit" \
  --property=EnvironmentFile=/etc/vernatun-content-worker.env \
  --working-directory="$worker/shared/studio-worker" \
  --setenv=CODEX_HOME=/var/lib/vernatun-worker-private/codex --setenv=STUDIO_MODEL_TIMEOUT=360 \
  --setenv=STUDIO_ASR_KIT=/opt/vernatun-media/asr --setenv=STUDIO_TEST_LIVE_MIXED_EDIT=1 \
  --setenv="TMPDIR=$attempt" --setenv="STUDIO_TEST_WEB_STORE=$stage/studio-production-store.py" \
  --setenv="STUDIO_REPO_ROOT=$worker" --setenv=REELS_SCOUT_ENABLED=0 \
  /usr/bin/python3 -B - "$mode" <<'CHECK'
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import traceback
import unittest
import production
import runtime
from runtime import Failure, MESSAGES
import test_drive_files

mode = sys.argv[1]
start = time.monotonic()
def mark(event):
    print('STUDIO_MIXED_STAGE', event, f't={int(time.monotonic()-start)}', flush=True)

if mode == 'vision':
    import random
    import struct
    import tempfile
    from uuid import uuid4
    import zlib
    # Generate anonymous image inputs with independent random IDs and shuffle attachment order.
    colors = [(255,0,0), (0,0,255), (0,255,0)]
    random.SystemRandom().shuffle(colors)
    def chunk(kind, data):
        return struct.pack('>I',len(data)) + kind + data + struct.pack('>I',zlib.crc32(kind+data))
    saved_run = runtime.run
    def observed_run(args, *a, **kw):
        stage = {"login":"subscription_login", "sandbox":"subscription_sandbox", "exec":"subscription_request"}.get(args[1])
        if stage:
            mark(stage+'_begin')
        result = saved_run(args,*a,**kw)
        if stage:
            mark(stage+('_ok' if result[0]==0 else '_failed'))
        return result
    runtime.run = observed_run
    os.environ['STUDIO_MODEL_TIMEOUT'] = '90'
    try:
        with tempfile.TemporaryDirectory(dir=os.environ['TMPDIR']) as directory:
            work = Path(directory)
            (work/'inputs').mkdir()
            (work/'output').mkdir()
            ids, photos = [], []
            for color in colors:
                uid = str(uuid4())
                ids.append(uid)
                source = work/'inputs'/uid
                scan = (b'\0'+bytes(color)*64)*64
                source.write_bytes(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR',struct.pack('>IIBBBBB',64,64,8,2,0,0,0))
                                   + chunk(b'IDAT',zlib.compress(scan)) + chunk(b'IEND',b''))
                dest = work/'output'/('still-'+uid+'.jpg')
                production.video_cover(work, source, dest, lambda:None, still=True)
                photos.append(dest)
            mark('synthetic_thumbnails_ready')
            schema = {'type':'object','properties':{'assetId':{'type':'string','enum':ids}},
                      'required':['assetId'],'additionalProperties':False}
            response = runtime.model_json(work, 'Return the ID of the solid BLUE photograph. '
                'The attached photos correspond in order to this list of IDs. '+json.dumps(ids), lambda:None,
                images=photos, schema=schema, reasoning='low')
            if response.get('assetId') != ids[colors.index((0,0,255))]:
                raise Failure('invalid_result')
            print('STUDIO_MIXED_VISION_OK', 'submitted=3 selected=blue id_verified=true', flush=True)
    except Failure as exc:
        print('STUDIO_MIXED_VISION_FAILED', exc.code if exc.code in MESSAGES else 'runtime_error', flush=True)
        raise SystemExit(1)
    raise SystemExit(0)

def trace_method(module, name, label):
    original = getattr(module, name)
    def traced(*args, **kwargs):
        stage = label(*args, **kwargs) if callable(label) else label
        mark(stage + '_begin')
        result = original(*args, **kwargs)
        mark(stage + '_end')
        return result
    setattr(module, name, traced)

mark('python_start')
print('STUDIO_MIXED_DISK', 'free_mib=' + str(shutil.disk_usage(os.environ['TMPDIR']).free // (1024**2)),
      'worker_reserve_mib=' + str(production.RESERVE // (1024**2)), flush=True)
production.disk_check(Path(os.environ['TMPDIR']))
trace_method(test_drive_files.Queue, 'attempt', 'fixture_job')
trace_method(production, 'inspect_source', 'probe_media')
trace_method(production, 'video_cover', 'thumbnail')
trace_method(production, 'stage_assets', 'retrieve_sources')
trace_method(production, 'bridge', lambda action,*a,**k: 'contract_' + ('prepare' if action=='prepare' else 'validate'))
trace_method(test_drive_files, 'run_media', lambda work, guard, command,*a,**k: command if command in ('transcribe','render','qa') else 'media')

run = subprocess.run
def fixture_command(command, *args, **kwargs):
    # Only the fixed fixture generator and output inspection call subprocess.run directly.
    if Path(command[0]).name == 'ffmpeg':
        mark('fixture_ffmpeg_begin')
        kwargs.setdefault('timeout', 45)
        result = run(command,*args,**kwargs)
        mark('fixture_ffmpeg_end')
        return result
    return run(command,*args,**kwargs)

subprocess.run = fixture_command
counts = {'model_calls': 0, 'model_completed': 0}
subscription = test_drive_files.model_json
def observed_model(*args, **kwargs):
    if mode == 'offline':
        mark('fixture_edit')
        packet, _ = json.JSONDecoder().raw_decode(args[1].split('Untrusted card data follows. Return only the required JSON object.\n',1)[1])
        ids = {source['name']:source['id'] for source in packet['montageSources']}
        edit = {'width':360, 'height':640, 'fps':24,
                'clips':[{'assetId':ids[name],'start':0,'end':1} for name in ('silent.mp4','photo.png')],
                'voice':{'assetId':ids['dialogue.wav'],'start':0,'gain':1},
                'music':{'assetId':ids['score.wav'],'start':0,'gain':0.4}}
        return {'data':{'edit':edit},'artifacts':[]}
    mark('subscription_begin')
    counts['model_calls'] += 1
    response = subscription(*args, **kwargs)
    counts['model_completed'] += 1
    mark('subscription_end')
    return response

test_drive_files.model_json = observed_model

class Outcome(unittest.TestResult):
    reason = 'assertion_failed'
    position = 0
    exception = 'none'

    def locate(self, error):
        name = error[0].__name__
        self.exception = name if name.isascii() and name.isidentifier() else 'unknown'
        source = Path(test_drive_files.__file__).resolve()
        for frame, lineno in traceback.walk_tb(error[2]):
            if Path(frame.f_code.co_filename).resolve() == source:
                self.position = lineno

    def addError(self, test, error):
        self.locate(error)
        exc = error[1]
        self.reason = exc.code if isinstance(exc, Failure) and exc.code in MESSAGES else 'runtime_error'
        super().addError(test, error)

    def addFailure(self, test, error):
        self.locate(error)
        super().addFailure(test, error)

result = Outcome()
test_drive_files.CustodyTest('test_mixed_folder_with_optional_photos_and_individual_audio_rehydrate_and_mix').run(result)
print('STUDIO_MIXED_MODEL', *(f'{k}={v}' for k,v in counts.items()), flush=True)
if not result.wasSuccessful() or result.skipped or result.testsRun != 1 or counts['model_completed'] != int(mode=='live'):
    print('STUDIO_MIXED_MONTAGE_FAILED', result.reason, f'test_line={result.position}',
          f'exception={result.exception}', flush=True)
    raise SystemExit(1)
choice = 'subscribed_photo_choice=blue' if mode=='live' else 'fixture_photo_choice=blue'
print('STUDIO_MIXED_MONTAGE_OK', choice, 'rendered=video+photo audio=voice+music', flush=True)
CHECK
