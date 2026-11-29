#!/usr/bin/env python3
"""Local, offline media-tool audit. Does not install packages or start CI."""
import argparse
import importlib.util
import json
import shutil
import subprocess
import tempfile
from pathlib import Path


def probe(name, arguments):
    executable = shutil.which(name)
    if not executable:
        return {'status': 'MISSING'}
    try:
        p = subprocess.run([executable, *arguments], capture_output=True, text=True, timeout=15)
        return {'status': 'AVAILABLE' if p.returncode == 0 else 'CHECK_FAILED',
                'version': (p.stdout or p.stderr).splitlines()[0][:250] if (p.stdout or p.stderr).splitlines() else '',
                'returncode': p.returncode}
    except (OSError, subprocess.TimeoutExpired) as e:
        return {'status': 'CHECK_FAILED', 'reason': str(e)}


def ffmpeg_smoke():
    if not shutil.which('ffmpeg') or not shutil.which('ffprobe'):
        return {'status': 'BLOCKED'}
    try:
        with tempfile.TemporaryDirectory(prefix='vernatun-test-') as d:
            p = Path(d) / 'test.mp4'
            subprocess.run(['ffmpeg','-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=360x640:rate=30:duration=1','-f','lavfi','-i','sine=frequency=440:duration=1','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-shortest','-threads','2',str(p)], check=True, capture_output=True, timeout=30)
            subprocess.run(['ffmpeg','-nostdin','-v','error','-xerror','-i',str(p),'-f','null','-'],check=True,capture_output=True,timeout=30)
            return {'status':'PASS', 'scope':'synthetic H.264/AAC encode and full decode'}
    except (OSError,subprocess.SubprocessError) as e:
        return {'status':'FAIL','reason':str(e)}


def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--json-out', type=Path)
    a=ap.parse_args()
    tools = {k:probe(k,v) for k,v in {'ffmpeg':['-version'],'ffprobe':['-version'],'node':['--version'],'npm':['--version'],'hyperframes':['--version'],'remotion':['--version'],'yt-dlp':['--version'],'whisper-cli':['--help'],'whisper':['--help']}.items()}
    modules = {k:bool(importlib.util.find_spec(k)) for k in ('whisper','faster_whisper','vosk','ctranslate2','PIL','yt_dlp')}
    out={'tools':tools,'python_modules_present':modules,'ffmpeg_smoke':ffmpeg_smoke(),'asr':'NOT_VERIFIED: a multilingual model and real speech smoke test are mandatory','note':'No network or Actions invoked. CLI absence on PATH does not exclude an separately provisioned local bundle.'}
    rendered=json.dumps(out,ensure_ascii=False,indent=2)
    print(rendered)
    if a.json_out:
        a.json_out.write_text(rendered+'\n',encoding='utf-8')
    return 0
if __name__=='__main__':
    raise SystemExit(main())
