"""Read-only Git object fingerprints for the three legacy deployment packages.

Look up the reported IDs among objects reachable from the factory's main branch.
A blob match covers the exact gzip bytes. A tree match covers names, file bytes,
executable bits, and link targets. It does not cover tar headers, so this probe
never unlinks an archive. No member names or individual file hashes are logged.
"""
import gzip
import hashlib
import io
import os
from pathlib import Path
import stat
import tarfile


def git_hash(kind, data):
    prefix = kind + b" " + str(len(data)).encode() + b"\0"
    result = hashlib.sha1(prefix)
    result.update(data)
    return result.digest()


def tree_hash(tree):
    rows = []
    for name, value in tree.items():
        directory = isinstance(value, dict)
        mode, oid = (b"40000", tree_hash(value)) if directory else value
        rows.append((name + (b"/" if directory else b""), mode + b" " + name + b"\0" + oid))
    return git_hash(b"tree", b"".join(row for _, row in sorted(rows)))


def archive_trees(raw):
    with gzip.GzipFile(fileobj=io.BytesIO(raw)) as gz:
        data = gz.read(128 * 1024**2 + 1)
    if len(data) > 128 * 1024**2:
        raise ValueError("expanded size")
    root, seen = {}, set()
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as tar:
        for member in tar:
            name = Path(member.name)
            if name in seen or name.is_absolute() or ".." in name.parts or len(name.parts) > 64 or len(seen) >= 20000:
                raise ValueError("unsupported tree")
            seen.add(name)
            if not name.parts and member.isdir():
                continue
            node = root
            for part in name.parts[:-1]:
                node = node.setdefault(os.fsencode(part), {})
                if not isinstance(node, dict):
                    raise ValueError("path collision")
            leaf = os.fsencode(name.name)
            if member.isdir():
                if not isinstance(node.setdefault(leaf, {}), dict):
                    raise ValueError("directory collision")
            elif member.isfile() and leaf not in node:
                with tar.extractfile(member) as file:
                    node[leaf] = (b"100755" if member.mode & 0o100 else b"100644", git_hash(b"blob", file.read()))
            elif member.issym() and leaf not in node:
                node[leaf] = (b"120000", git_hash(b"blob", os.fsencode(member.linkname)))
            else:
                raise ValueError("unsupported entry")
        if any(memoryview(data)[tar.offset:]):
            raise ValueError("trailing data")
    while root:
        yield tree_hash(root).hex()
        if len(root) != 1 or not isinstance((child := next(iter(root.values()))), dict):
            return
        root = child


if __name__ == "__main__":
    for name in ("build-fix.tgz", "production-fixes.tgz", "source-20261108.tgz"):
        archive = Path("/opt/content-factory", name)
        try:
            info = archive.lstat()
            if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= 32 * 1024**2:
                raise ValueError("unexpected file")
            with archive.open("rb") as file:
                if not os.path.samestat(info, os.fstat(file.fileno())):
                    raise ValueError("file changed")
                raw = file.read(32 * 1024**2 + 1)
            if len(raw) != info.st_size:
                raise ValueError("size changed")
            print("CF_PACKAGE_BLOB", name, git_hash(b"blob", raw).hex(), flush=True)
            for depth, oid in enumerate(archive_trees(raw)):
                print("CF_PACKAGE_TREE", name, depth, oid, flush=True)
        except (OSError, ValueError, EOFError, tarfile.TarError):
            print("CF_PACKAGE_RETAINED_UNVERIFIED", name)
