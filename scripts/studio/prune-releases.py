"""Reclaim only audited, fully recoverable program releases after the December rollout."""
import fcntl
import hashlib
import os
import re
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tarfile

WEB = Path("/opt/content-factory")
WORKER = Path("/opt/vernatun-media/worker")
CURRENT = "18ccac527cce59ec9c4cc2c3546135f75de126af"
PREVIOUS_WEB = "393c71cc0c35988e5e79b6ac3cf28fed5aa69bc0"
PREVIOUS_WORKER = "d0d72c4e440ed94921d919de143d1beceeb52dfb"
OLD_WEB = "4d5d674bd4b52d72bee153f0898824d74686f11a"
OLD_WORKERS = ("200be90725159fa8b0ef41e02bf557409056860a", "cf80216ad9e2e50087a6f70dfaef270df811d543")


def digest(stream):
    h = hashlib.sha256()
    while data := stream.read(1024 * 1024):
        h.update(data)
    return h.digest()


def same_as_archive(root, archive, *, git):
    """Check every entry on both sides without traversing release symlinks."""
    live = {}
    def walk(directory):
        for entry in directory.iterdir():
            info = entry.lstat()
            live[entry.relative_to(root)] = info
            if stat.S_ISDIR(info.st_mode):
                walk(entry)
    walk(root)
    seen = set()
    with tarfile.open(archive, "r|gz") as tar:
        for member in tar:
            name = Path(member.name)
            if name == Path("."):
                if not member.isdir():
                    return False
                continue
            if name.is_absolute() or ".." in name.parts or name in seen or name not in live:
                return False
            seen.add(name)
            entry, info = root / name, live[name]
            if member.issym():
                if not stat.S_ISLNK(info.st_mode) or os.readlink(entry) != member.linkname:
                    return False
            elif member.isdir():
                if not stat.S_ISDIR(info.st_mode):
                    return False
            elif member.islnk():
                target = Path(member.linkname)
                if target not in seen or target not in live or not stat.S_ISREG(info.st_mode) or not os.path.samestat(info, live[target]):
                    return False
            elif member.isfile():
                if not stat.S_ISREG(info.st_mode) or info.st_size != member.size:
                    return False
                with entry.open("rb") as file, tar.extractfile(member) as source:
                    if digest(file) != digest(source):
                        return False
            else:
                return False
            if git:
                if bool(member.mode & 0o111) != bool(info.st_mode & 0o111):
                    return False
            elif (member.mode, member.uid, member.gid) != (stat.S_IMODE(info.st_mode), info.st_uid, info.st_gid):
                return False
    return seen == live.keys()


def in_use(root):
    prefix = str(root)
    def within(path):
        return path == prefix or path.startswith(prefix + "/")
    # Check mountpoints and bind-mount sources, including mounts within this tree.
    for line in Path("/proc/self/mountinfo").read_text().splitlines():
        if any(within(col) for col in line.split()[3:5]):
            return True
    for proc in Path("/proc").glob("[0-9]*"):
        try:
            refs = [proc / name for name in ("root", "cwd", "exe")]
            refs.extend((proc / "fd").iterdir())
            for ref in refs:
                try:
                    if within(os.readlink(ref)):
                        return True
                except FileNotFoundError:
                    pass
            if prefix in (proc / "maps").read_text(errors="replace"):
                return True
        except (FileNotFoundError, ProcessLookupError):
            continue
        except PermissionError:
            # Cannot establish that no process holds it.
            return True
    return False


def require_live_versions():
    for base, previous, service in ((WEB, PREVIOUS_WEB, "content-factory"), (WORKER, PREVIOUS_WORKER, "vernatun-content-worker")):
        current = base / "releases" / CURRENT
        rollback = base / "releases" / previous
        if (base / "current").resolve(strict=True) != current or rollback.resolve(strict=True) != rollback or not rollback.is_dir():
            raise RuntimeError("unexpected current or rollback release")
        subprocess.run(["systemctl", "is-active", "--quiet", service + ".service"], check=True)
        pid = subprocess.check_output(["systemctl", "show", "-p", "MainPID", "--value", service + ".service"], text=True).strip()
        if not pid.isdecimal() or Path("/proc", pid, "cwd").resolve(strict=True) != current:
            raise RuntimeError("unexpected service working directory")


def prune(root, archive, *, git):
    if not os.path.lexists(root):
        print("CF_PRUNE_ALREADY_ABSENT", root.name)
        return
    if root.resolve(strict=True) != root or not root.is_dir() or archive.resolve(strict=True) != archive or not archive.is_file():
        raise RuntimeError("unexpected release or archive location")
    if in_use(root):
        print("CF_PRUNE_RETAINED_IN_USE", root.name)
        return
    if not same_as_archive(root, archive, git=git):
        print("CF_PRUNE_RETAINED_DIFFERENCES", root.name)
        return
    require_live_versions()
    if in_use(root):
        print("CF_PRUNE_RETAINED_IN_USE", root.name)
        return
    size = int(subprocess.check_output(["du", "-sx", "-B1", "--", root]).split()[0])
    shutil.rmtree(root)
    print("CF_PRUNE_VERIFIED_REMOVAL", root.name, size, flush=True)


def main(stage):
    if os.getuid() != 0 or stage.resolve(strict=True) != stage or stage.parent != Path("/var/tmp") or not stage.name.startswith("cf-prune."):
        raise RuntimeError("unexpected staging directory")
    with open("/run/lock/vernatun-studio-install.lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        require_live_versions()
        backup = WEB / "backups" / ("20261123T133807Z-" + PREVIOUS_WEB)
        root = WEB / "releases" / OLD_WEB
        if (backup / "old-current").read_text().strip() == str(root):
            prune(root, backup / "previous-release.tar.gz", git=False)
        else:
            print("CF_PRUNE_RETAINED_DIFFERENT_BACKUP", root.name)
        for version in OLD_WORKERS:
            prune(WORKER / "releases" / version, stage / (version + ".tgz"), git=True)


def reclaim_archived_web():
    # These two retired builds predate both the live app and its immediate rollback.
    current = WEB / "releases" / "0264cd277a7f7048e212c63168a6ec377b04b9c1"
    rollback = WEB / "releases" / "4acfd3a5021ca44a12d5e54f744a323ff464f5b0"
    retired = ("9d6f4adc6e0b2722dd91656c6b0a45a31aa0690f", "53c53f71ca01a895468178ec2e0e30db0724f066")
    with open("/run/lock/vernatun-studio-install.lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if (WEB / "current").resolve(strict=True) != current or rollback.resolve(strict=True) != rollback:
            raise RuntimeError("Unexpected live or rollback release")
        subprocess.run(["systemctl", "is-active", "--quiet", "content-factory.service"], check=True)
        for version in retired:
            root = WEB / "releases" / version
            if not root.exists() or shutil.disk_usage(WEB).free >= 7120000000:
                continue
            for record in sorted((WEB / "backups").glob("*/old-current")):
                if record.resolve(strict=True) != record or not re.fullmatch(r"\d{8}T\d{6}Z-[a-f0-9]{40}", record.parent.name):
                    continue
                if record.read_text().strip() == str(root):
                    prune(root, record.parent / "previous-release.tar.gz", git=False)
                    if not root.exists():
                        break
        print("CF_AVAILABLE_BYTES", shutil.disk_usage(WEB).free, flush=True)


if __name__ == "__main__":
    if sys.argv[1:] == ["--archived-web"]:
        reclaim_archived_web()
    else:
        main(Path(sys.argv[1]))
