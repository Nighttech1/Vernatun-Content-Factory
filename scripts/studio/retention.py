"""Rotate only attested Studio code. Never traverse data or prune Docker."""
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile

WEB = Path('/opt/content-factory')
WORKER = Path('/opt/vernatun-media/worker')
BASES = {'web': WEB, 'worker': WORKER}
SERVICES = {'web': 'content-factory', 'worker': 'vernatun-content-worker'}
SHA = re.compile('[a-f0-9]{40}')
STAMP = re.compile('[0-9]{8}T[0-9]{6}Z-[a-f0-9]{40}')
# Successful Actions release 49840564949 and its verified rollback pair.
INITIAL = ['d515305ce0c8ef5639d47221929e63a5db2f0235',
           '76fbdc57b04d74f7d423b9e8cdda6d9b7ab957f7']


def check(ok):
    if not ok:
        raise RuntimeError('Studio ownership, release or recovery check failed')


def real(p):
    check(p.resolve(strict=True) == p)
    return p


def owned_directory(p):
    s = real(p).stat()
    check(p.is_dir() and s.st_uid == os.getuid() and not s.st_mode & 0o022)
    return p


def fingerprint(root):
    """Do not follow links, even those pointing at shared runtime folders."""
    h = hashlib.sha256()
    device = real(root).stat().st_dev
    def visit(p):
        st = p.lstat()
        check(st.st_dev == device)
        h.update(os.fsencode(str(p.relative_to(root))) + b'\0')
        if stat.S_ISDIR(st.st_mode):
            h.update(b'D')
            for entry in sorted(p.iterdir()):
                visit(entry)
        elif stat.S_ISLNK(st.st_mode):
            h.update(b'L' + os.fsencode(os.readlink(p)) + b'\0')
        else:
            check(stat.S_ISREG(st.st_mode) and st.st_nlink == 1)
            check(not re.search(r'(^\.env($|\.)|\.(db|sqlite3?|bak)(-.*)?$)', p.name, re.I))
            with p.open('rb') as f:
                digest = hashlib.sha256()
                for block in iter(lambda: f.read(1024*1024), b''):
                    digest.update(block)
                h.update(b'F' + digest.digest())
    visit(root)
    return h.hexdigest()


def busy(p):
    prefix = str(p)
    for line in Path('/proc/self/mountinfo').read_text().splitlines():
        if any(v == prefix or v.startswith(prefix+'/') for v in line.split()[3:5]):
            return True
    for proc in Path('/proc').glob('[0-9]*'):
        try:
            for ref in [proc/'root', proc/'cwd', proc/'exe', *(proc/'fd').iterdir()]:
                try:
                    value = os.readlink(ref)
                except FileNotFoundError:
                    continue
                if value == prefix or value.startswith(prefix+'/'):
                    return True
            if any(prefix.encode() in (proc/name).read_bytes() for name in ('maps','cmdline')):
                return True
        except (FileNotFoundError, ProcessLookupError):
            continue
        except PermissionError:
            return True
    return False


def dependency(p):
    for folder in ['/etc/systemd/system','/run/systemd/system','/etc/cron.d',
                   '/etc/crontab','/var/spool/cron','/etc/nginx']:
        if os.path.exists(folder):
            rc = subprocess.run(['grep','-rFqs','--',str(p),folder]).returncode
            if rc != 1:
                return True
    return False


def live():
    result = {}
    for key, base in BASES.items():
        owned_directory(base/'releases')
        link = base/'current'
        target = link.resolve(strict=True)
        check(link.is_symlink() and target.parent == base/'releases' and SHA.fullmatch(target.name))
        unit = SERVICES[key]+'.service'
        subprocess.run(['systemctl','is-active','--quiet',unit],check=True)
        pid = subprocess.check_output(['systemctl','show','-p','MainPID','--value',unit],text=True).strip()
        check(pid.isdecimal() and Path('/proc',pid,'cwd').resolve(strict=True) == target)
        result[key] = target.name
    return result


def health():
    origin = 'https://content.vernatunspeakclub.com'
    def read(route):
        return subprocess.check_output(['curl','-fsSL','--max-time','20',origin+route])
    print('Checking growth and static assets',flush=True)
    page = read('/growth')
    check(b'growth-center-funnel' in page)
    asset = re.search(rb'["\'](/_next/static/[-a-zA-Z0-9_./]+\.(?:css|js))["\']',page)
    check(asset and read(asset[1].decode()))
    print('Checking Studio and session',flush=True)
    check(read('/studio') and read('/studio/custom-reels'))
    check(json.loads(read('/api/studio-production/session')).get('configured') is True)


def protected_archives(backups):
    protected = set()
    for name in ('restore-program.sh','runtime-recovery.info'):
        for p in backups.glob('*/'+name):
            text = real(p).read_text()
            anchors = (re.findall(r"""^anchor_name=['"]?([0-9]{8}T[0-9]{6}Z-[a-f0-9]{40})""",text,re.M)
                       if name.endswith('.sh') else text.splitlines()[:1])
            check(anchors and all(STAMP.fullmatch(a) for a in anchors))
            protected.update(anchors)
    return protected


def write_state(path, state):
    with tempfile.NamedTemporaryFile('w', dir=path.parent, delete=False) as f:
        json.dump(state, f, sort_keys=True)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name,path)


def load_state(path, running):
    if os.path.lexists(path):
        check(real(path).stat().st_uid == os.getuid() and not path.stat().st_mode & 0o077)
        state = json.loads(path.read_text())
    else:
        state = {key: {'history': INITIAL.copy() if sha == INITIAL[0] else [sha], 'hash': {}}
                 for key,sha in running.items()}
    for key in BASES:
        ids = state[key]['history']
        check(ids and len(set(ids)) == len(ids) and all(SHA.fullmatch(i) for i in ids))
    return state


def capture(state, running):
    for key,sha in running.items():
        part = state[key]
        if part['history'][0] != sha:
            part['history'] = [sha] + [v for v in part['history'] if v != sha]
        for version in part['history'][:2]:
            p = BASES[key]/'releases'/version
            if version not in part['hash'] and p.is_dir():
                try:
                    part['hash'][version] = fingerprint(p)
                except (OSError,RuntimeError):
                    print('SKIP unclassified files',key,version)


def candidate(base, version, expected):
    root = owned_directory(base/'releases')
    check(SHA.fullmatch(version))
    src = root/version
    if base == WEB:
        # A direct roll-out links to the original speech model, even after
        # multiple releases. Keep the model source outside rotation forever.
        check(version != '81ba5ce977ff69d8ec5e3f0b01f989760e093902')
        for release in root.iterdir():
            if not SHA.fullmatch(release.name):
                continue
            model = release/'scripts/speech-ru'
            if model.is_symlink():
                check(src not in model.resolve(strict=True).parents)
    quarantine = root/('.retiring-'+version)
    check(not (os.path.lexists(src) and os.path.lexists(quarantine)))
    path = quarantine if os.path.lexists(quarantine) else src
    check(real(path).is_dir() and not busy(path) and not dependency(src))
    for label in ('current','previous'):
        link = base/label
        if os.path.lexists(link):
            check(link.is_symlink() and link.resolve(strict=True) not in (src,quarantine))
    check(expected and fingerprint(path) == expected)
    return src, quarantine, path


def archive_for(src, path, backups):
    """Only retire a checked, redundant tar of precisely the retired code."""
    anchors = protected_archives(backups)
    for receipt in backups.glob('*/old-current'):
        folder = receipt.parent
        if not STAMP.fullmatch(folder.name) or folder.name in anchors:
            continue
        if real(receipt).read_text().strip() != str(src):
            continue
        archive = folder/'previous-release.tar.gz'
        if not os.path.lexists(archive):
            continue
        check(real(archive).is_file() and archive.stat().st_nlink == 1 and not busy(archive))
        check(not (folder/'restore-program.sh').exists())
        subprocess.run(['tar','--compare','--gzip','--file',archive,'-C',path],
                       stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True)
        # tar --compare alone permits extra files on disk. Compare the whole stream too.
        def stream(cmd):
            h = hashlib.sha256()
            with subprocess.Popen(cmd,stdout=subprocess.PIPE) as proc:
                for block in iter(lambda: proc.stdout.read(1024*1024),b''):
                    h.update(block)
                check(proc.wait() == 0)
            return h.digest()
        if stream(['gzip','-dc',archive]) == stream(['tar','-C',path,'-cf','-','.']):
            yield archive


def rotate(state, running, preview):
    for key,base in BASES.items():
        part = state[key]
        ids = part['history']
        print(key,'current',ids[0],'rollback',ids[1] if len(ids)>1 else 'unknown')
        for p in (base/'releases').iterdir():
            if SHA.fullmatch(p.name) and p.name not in ids:
                print('SKIP unregistered',key,p.name)
        if len(ids) >= 2:
            check(real(base/'releases'/ids[1]).is_dir())
            print('KEEP verified pair',key)
        for version in ids[2:]:
            src = base/'releases'/version
            q = src.parent/('.retiring-'+version)
            if not any(os.path.lexists(p) for p in (src,q)):
                continue
            expected = part['hash'].get(version)
            try:
                check(all(real(src.parent/i).is_dir() for i in ids[:2]))
                check(running == live() and running[key] == ids[0])
                src,q,path = candidate(base,version,expected)
                if preview:
                    print('WOULD_RETIRE',key,version)
                    continue
                if path == src:
                    src.rename(q)
                health()
                check(live() == running)
                candidate(base,version,expected)
                if key == 'web':
                    for a in archive_for(src,q,owned_directory(WEB/'backups')):
                        check(a.parent.name not in protected_archives(WEB/'backups'))
                        check(not busy(a) and not dependency(a))
                        a.unlink()
                        print('RETIRED duplicate program archive',a.parent.name)
                check(live() == running and not busy(q))
                shutil.rmtree(q)
                print('RETIRED',key,version)
            except (OSError,RuntimeError,subprocess.SubprocessError,ValueError) as exc:
                if not preview and q.is_dir() and not q.is_symlink() and not os.path.lexists(src):
                    q.rename(src)
                print('SKIP protected or changed',key,version,type(exc).__name__)


UPLOAD = re.compile(r'vernatun-studio-[a-f0-9]{40}-[0-9]+-[0-9]+')
FILES = set(('app.tar.gz worker.tar.gz asr.tar.gz asr-installed.sha256 brand-fonts.tar.gz '
             'fonts.cms checksums web-release.sh apply-release.sh deploy-worker.sh dataset.json '
             'restore-runtime.sh stream-runtime.sh runtime-snapshot-mode verified-archive-mode '
             '.studio-upload-v1').split())


def legacy_upload(p, children):
    # One observed December transport directory predates upload markers.
    # Require the actual package and every checksum, never a prefix alone.
    if p.name.removeprefix('.retiring-') != 'vernatun-studio-9e1e3f2c4a16822f76b1153b61f212afd7c76815-49389220982-1':
        return False
    names = {f.name for f in children}
    files = {'app.tar.gz','worker.tar.gz','asr-installed.sha256','brand-fonts.tar.gz',
             'web-release.sh','apply-release.sh','dataset.json','stream-runtime.sh','restore-runtime.sh'}
    if names != files | {'checksums'} or (p/'checksums').stat().st_size > 4096:
        return False
    for line in (p/'checksums').read_text().splitlines():
        match = re.fullmatch(r'([0-9a-f]{64})  ([A-Za-z0-9.-]+)',line)
        if not match or match[2] not in files:
            return False
        files.remove(match[2])
        with (p/match[2]).open('rb') as src:
            h = hashlib.sha256()
            for block in iter(lambda:src.read(1024*1024),b''):
                h.update(block)
            if h.hexdigest()!=match[1]:
                return False
    return not files


def stale_uploads(parent, preview):
    # A transfer holds the project lease. Only clean our marked directories
    # after a full day (job timeout is under 30 minutes), never a live upload.
    import time
    for p in parent.glob('vernatun-studio-*'):
        if not UPLOAD.fullmatch(p.name):
            continue
        try:
            owned_directory(p)
            marker = p/'.studio-upload-v1'
            check(time.time()-p.stat().st_mtime > 86400)
            children = list(p.iterdir())
            for child in children:
                check(child.name in FILES and real(child).is_file() and child.stat().st_nlink == 1)
            if marker in children:
                check(marker.read_text().strip() == p.name)
            else:
                if preview:
                    print('SKIP unmarked upload until checksum verification',p.name)
                    continue
                check(legacy_upload(p,children))
            check(not busy(p))
            if not preview:
                for child in children:
                    if child!=marker:
                        child.unlink()
                marker.unlink(missing_ok=True)
                p.rmdir()
            print('WOULD_RETIRE' if preview else 'RETIRED','abandoned upload',p.name)
        except (RuntimeError,OSError,ValueError):
            print('SKIP unverified or recent upload',p.name)


def retire_cancelled_upload(parent):
    """Only the completed transport for Actions run 49389220982, attempt 1."""
    sha = '9e1e3f2c4a16822f76b1153b61f212afd7c76815'
    stage = parent/f'vernatun-studio-{sha}-49389220982-1'
    quarantine = parent/('.retiring-'+stage.name)
    if not os.path.lexists(stage) and not os.path.lexists(quarantine):
        print('STUDIO_UPLOAD_ALREADY_ABSENT')
        return
    check(not (os.path.lexists(stage) and os.path.lexists(quarantine)))
    running = live()
    check(sha not in running.values())
    for base in BASES.values():
        check(not (base/'releases'/sha).exists())
    def verify(folder):
        import time
        owned_directory(folder)
        check(time.time()-folder.stat().st_mtime > 86400)
        files = list(folder.iterdir())
        check(all(real(f).is_file() and f.stat().st_nlink==1 and f.stat().st_uid==os.getuid() for f in files))
        check(not busy(folder) and not dependency(stage))
        check(legacy_upload(folder,files))
        return files
    health()
    if os.path.lexists(stage):
        verify(stage)
        stage.rename(quarantine)
    try:
        files = verify(quarantine)
        check(live()==running)
        health()
        check(not busy(quarantine))
        size = sum(f.stat().st_blocks*512 for f in files)
    except BaseException:
        if not os.path.lexists(stage) and not quarantine.is_symlink():
            quarantine.rename(stage)
        raise
    for f in files:
        f.unlink()
    quarantine.rmdir()
    check(not os.path.lexists(stage) and not os.path.lexists(quarantine))
    print('STUDIO_VERIFIED_UPLOAD_REMOVED',len(files),size,'bytes',flush=True)
    check(live()==running)
    health()


def direct_history(state, running, directory=Path('/var/lib/nt-direct/Vernatun-Content-Factory.web')):
    """Reconstruct a read-only view from a verified direct web activation."""
    prior = state['web']['history'][0]
    if running['web'] == prior:
        return state
    check(state['worker']['history'][0] == running['worker'])
    owned_directory(directory)
    def marker(sha):
        p = real(directory/(sha+'.json'))
        attrs = p.stat()
        check(stat.S_ISREG(attrs.st_mode) and attrs.st_nlink == 1 and attrs.st_uid == os.getuid()
              and not attrs.st_mode & 0o077 and attrs.st_size < 2048)
        return json.loads(p.read_text())

    new = running['web']
    proof = marker(new)
    check(proof.get('worker') == running['worker'])
    origin = proof['speech_source']
    check(SHA.fullmatch(origin) and marker(origin) == {'worker':running['worker']})
    releases = WEB/'releases'
    model = real(releases/origin/'scripts/speech-ru')
    check((model/'model').is_dir() and (model/'libvosk.so').is_file())
    for sha in (prior,new):
        root = real(releases/sha)
        check((root/'server.js').is_file())
        check((root/'scripts/speech-ru').resolve(strict=True) == model)
        if sha != origin:
            check(marker(sha) == {'worker':running['worker'],'speech_source':origin})
    check(proof == {'worker':running['worker'],'speech_source':origin})
    check(live()==running)
    # Never turn a preview into a write or use an inferred pair for deletion.
    result = json.loads(json.dumps(state))
    result['web']['history'] = [new] + [v for v in state['web']['history'] if v != new]
    print('STUDIO_DIRECT_PAIR',new,prior)
    return result


def check_history(state,running):
    # Report only validated release IDs. Keep the preview fail-closed.
    for key in BASES:
        ids = state[key]['history']
        print('STUDIO_VERSION',key,'live',running[key],'history',ids[0],
              'prior',ids[1] if len(ids)>1 else 'none',
              'match',int(ids[0]==running[key]),flush=True)
    check(all(state[k]['history'][0] == running[k] for k in BASES))


def main(action, new=None):
    check(os.getuid()==0 and action in ('preview','before','full','worker','retire-49389220982'))
    with contextlib.ExitStack() as stack:
        locks = ['vernatun-studio-install','content-factory-deploy']
        if action=='retire-49389220982':
            locks.insert(0,'vernatun-studio-transfer')
        for name in locks:
            lock = Path('/run/lock/'+name+'.lock')
            if action == 'preview' and not lock.exists():
                continue
            f = stack.enter_context(lock.open('r' if action == 'preview' else 'a'))
            try:
                fcntl.flock(f, fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BlockingIOError:
                print('STUDIO_BUSY',name,flush=True)
                if action != 'preview':
                    raise
                # Do not plan deletions against an unstable snapshot.
                print('SKIP rotation preview: concurrent operation, inventory only')
                print('Service inventory',live())
                return
        if action=='retire-49389220982':
            before = shutil.disk_usage(WEB).free
            retire_cancelled_upload(Path('/var/tmp'))
            print('STUDIO_FREE_BYTES',before,shutil.disk_usage(WEB).free)
            return
        path = owned_directory(WEB/'backups')/'.studio-retention-v1.json'
        running = live()
        state = load_state(path,running)
        if action == 'before':
            health()
        if action in ('full','worker'):
            check(new == running['worker'] and (action=='worker' or new==running['web']))
            health()
        if action == 'preview':
            health()
        if action in ('preview','before'):
            stale_uploads(Path('/var/tmp'), action=='preview')
        if action != 'preview':
            capture(state,running)
            write_state(path,state)
        else:
            state = direct_history(state, running)
            check_history(state,running)
        if action != 'before':
            rotate(state,running,action=='preview')
        if action in ('full','worker'):
            check(live()==running)
            health()
        print('STUDIO_STORAGE_OK',action,'free_bytes',shutil.disk_usage(WEB).free)


if __name__=='__main__':
    main(*sys.argv[1:])
