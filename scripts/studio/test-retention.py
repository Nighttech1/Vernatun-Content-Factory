"""No network or real service mutations. Exercise the actual filesystem guards."""
from pathlib import Path
import contextlib
import io
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import retention as r

A,B = r.INITIAL
C,D = 'c'*40,'d'*40

class Guards(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.bases = {name: self.tmp/name for name in ('web','worker')}
        self.web = self.bases['web']
        self.statefile = self.web/'backups'/'.studio-retention-v1.json'
        self.statefile.parent.mkdir(parents=True)
        self.running = dict.fromkeys(self.bases,A)
        for key,base in self.bases.items():
            for v in (A,B,C,D):
                path = base/'releases'/v
                path.mkdir(parents=True)
                (path/'code').write_text(v)
            (base/'current').symlink_to(base/'releases'/A)
        mocks = patch.multiple(r,WEB=self.web,BASES=self.bases,live=lambda:self.running,
                               busy=lambda p:False,dependency=lambda p:False,health=lambda:None)
        mocks.start()
        self.addCleanup(mocks.stop)
        self.old = self.web/'releases'/B
        self.backup = self.web/'backups'/('20261216T161523Z-'+A)
        self.backup.mkdir()
        (self.backup/'old-current').write_text(str(self.old))
        self.archive = self.backup/'previous-release.tar.gz'
        subprocess.run(['tar','-C',self.old,'-czf',self.archive,'.'],check=True)
        self.state = r.load_state(self.statefile,self.running)
        r.capture(self.state,self.running)

    def activate(self,version,keys=('web','worker')):
        for key in keys:
            self.running[key] = version
            link = self.bases[key]/'current'
            link.unlink()
            link.symlink_to(self.bases[key]/'releases'/version)
        r.capture(self.state,self.running)
        r.write_state(self.statefile,self.state)
        self.assertEqual(self.state,r.load_state(self.statefile,self.running))

    def sweep(self,preview=False):
        with contextlib.redirect_stdout(io.StringIO()):
            r.rotate(self.state,self.running,preview)

    def test_preview_idempotence_and_archive(self):
        self.activate(C)
        self.sweep(True)
        self.assertTrue(self.archive.exists() and self.old.exists())
        self.sweep()
        self.sweep()
        self.assertFalse(self.old.exists() or self.archive.exists())
        for base in self.bases.values():
            for version in (A,C,D):
                self.assertTrue((base/'releases'/version).is_dir())
        self.assertTrue((self.backup/'old-current').exists())

    def test_fail_before_switch_and_health_failure(self):
        self.sweep()
        self.assertTrue(self.old.exists())
        self.activate(C)
        with patch.object(r,'health',side_effect=RuntimeError()):
            self.sweep()
        self.assertTrue(self.old.exists() and self.archive.exists())

    def test_report_both_heads_without_repair(self):
        with contextlib.redirect_stdout(io.StringIO()) as stream:
            r.check_history(self.state,self.running)
            with self.assertRaises(RuntimeError):
                r.check_history(self.state,dict(self.running,web=C))
            with self.assertRaises(RuntimeError):
                r.check_history(self.state,dict(self.running,worker=D))
        self.assertEqual(stream.getvalue().count('match 0'),2)
        self.assertEqual(stream.getvalue().count('match 1'),4)
        self.assertFalse(self.statefile.exists())
        self.assertEqual(self.state['web']['history'][0], A)

    def test_independent_worker(self):
        self.activate(C,('worker',))
        self.sweep()
        self.assertTrue(self.old.exists())
        self.assertFalse((self.bases['worker']/'releases'/B).exists())

    def test_preserve_anchor(self):
        (self.backup/'restore-program.sh').write_text('anchor_name='+self.backup.name)
        self.activate(C)
        self.sweep()
        self.assertTrue(self.archive.exists())

    def test_protect_data_and_changed_builds(self):
        self.activate(C)
        (self.old/'user.sqlite3').write_text('protected')
        self.sweep()
        self.assertTrue((self.old/'user.sqlite3').exists())
        (self.old/'user.sqlite3').unlink()
        (self.old/'code').write_text('edited')
        self.sweep()
        self.assertTrue(self.old.is_dir())

    def test_previous_and_busy(self):
        self.activate(C)
        link=self.web/'previous'
        link.symlink_to(self.old)
        self.sweep()
        self.assertTrue(self.old.exists())
        link.unlink()
        with patch.object(r,'busy',return_value=True):
            self.sweep()
        self.assertTrue(self.old.exists())

    def test_resume(self):
        self.activate(C)
        q = self.old.with_name('.retiring-'+B)
        self.old.rename(q)
        self.sweep()
        self.assertFalse(q.exists() or self.old.exists())

    def test_outside(self):
        outside = self.tmp/'outside'
        self.old.rename(outside)
        self.old.symlink_to(outside)
        self.activate(C)
        self.sweep()
        self.assertTrue((outside/'code').is_file())
        with self.assertRaises(RuntimeError):
            r.candidate(self.web,'../outside','x')

    def test_abandoned_uploads(self):
        import os
        for idx in range(3):
            p = self.tmp/f'vernatun-studio-{C}-{idx}-1'
            p.mkdir()
            (p/'.studio-upload-v1').write_text(p.name)
            (p/'app.tar.gz').touch()
            if idx == 1:
                (p/'master.mp4').touch()
            if idx != 2:
                os.utime(p,(1,1))
            r.stale_uploads(self.tmp,True)
            self.assertTrue(p.is_dir())
            r.stale_uploads(self.tmp,False)
            self.assertEqual(p.exists(),idx!=0)

    def test_legacy_package_requires_all_checksums(self):
        import hashlib
        p=self.tmp/'vernatun-studio-9e1e3f2c4a16822f76b1153b61f212afd7c76815-49389220982-1'
        p.mkdir()
        names='app.tar.gz worker.tar.gz asr-installed.sha256 brand-fonts.tar.gz web-release.sh apply-release.sh dataset.json stream-runtime.sh restore-runtime.sh'.split()
        for name in names:
            (p/name).write_text('code')
        (p/'checksums').write_text(''.join(hashlib.sha256(b'code').hexdigest()+'  '+name+'\n' for name in names))
        self.assertTrue(r.legacy_upload(p,list(p.iterdir())))
        import os
        os.utime(p,(1,1))
        with patch.object(r,'health',side_effect=[None,RuntimeError()]):
            with self.assertRaises(RuntimeError):
                r.retire_cancelled_upload(self.tmp)
        self.assertTrue(p.is_dir())
        self.assertTrue(r.legacy_upload(p,list(p.iterdir())))
        (p/'worker.tar.gz').write_text('unexpected')
        self.assertFalse(r.legacy_upload(p,list(p.iterdir())))
        old = (p/'checksums').read_text()
        (p/'checksums').write_text('')
        self.assertFalse(r.legacy_upload(p,list(p.iterdir())))

        (p/'checksums').write_text(old)
        (p/'worker.tar.gz').write_text('code')
        r.retire_cancelled_upload(self.tmp)
        r.retire_cancelled_upload(self.tmp)
        self.assertFalse(p.exists())

    def test_verified_direct_preview(self):
        import json
        self.running['web']=C
        proof=self.tmp/'metadata'
        proof.mkdir()
        top=self.web/'releases'
        model=top/A/'scripts/speech-ru'
        (model/'model').mkdir(parents=True)
        (model/'libvosk.so').touch()
        (top/C/'scripts').mkdir()
        (top/C/'scripts/speech-ru').symlink_to(model)
        for sha in (A,C):
            (top/sha/'server.js').touch()
            file=proof/(sha+'.json')
            file.write_text(json.dumps(dict(worker=A,**({'speech_source':A} if sha==C else {}))))
            file.chmod(0o600)
        view=r.direct_history(self.state,self.running,proof)
        self.assertEqual(view['web']['history'][:2],[C,A])
        self.assertEqual(self.state['web']['history'][0],A)
        self.assertFalse(self.statefile.exists())
        with self.assertRaises(RuntimeError):
            r.direct_history(self.state,dict(self.running,worker=D),proof)
        file.chmod(0o644)
        with self.assertRaises(RuntimeError):
            r.direct_history(self.state,self.running,proof)
        file.unlink()
        with self.assertRaises(FileNotFoundError):
            r.direct_history(self.state,self.running,proof)

    def test_keep_linked_speech_model(self):
        releases=self.web/'releases'
        target=releases/B/'scripts/speech-ru'
        target.mkdir(parents=True)
        (releases/A/'scripts').mkdir()
        (releases/A/'scripts/speech-ru').symlink_to(target)
        signature=r.fingerprint(releases/B)
        with self.assertRaises(RuntimeError):
            r.candidate(self.web,B,signature)
        self.assertTrue(target.is_dir())

    def test_disk(self):
        guard = Path(__file__).with_name('storage-guard.sh')
        for used,free,status in [(100,13,0),(100,8,3),(108,12,3)]:
            script = 'source "$1"; df(){ echo header; echo disk $((120<<30)) $(($2x<<30)) $(($3x<<30)); }; studio_capacity 1073741824'.replace('$2x',str(used)).replace('$3x',str(free))
            result = subprocess.run(['bash','-ec',script,'_',guard],capture_output=True)
            self.assertEqual(result.returncode,status,result.stderr)

if __name__ == '__main__':
    import os, sys
    if os.environ.get('GITHUB_ACTIONS') == 'true' and Path('.git').exists():
        from test_contract import contract
        print('STUDIO_WEB_TREE', *contract('HEAD'), file=sys.stderr, flush=True)
    unittest.main(verbosity=2)
