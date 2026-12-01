"""Assemble main's reviewed Studio/Plan changes on the production growth branch."""
import argparse
from pathlib import Path
import re
import subprocess

# The December Studio-only web release was an overlay on the deployed 393c71c,
# not a checkout of the Git revision named by its release directory. The monthly
# growth release branch carries those same production-only marketing and design files.
MAIN_BASE = "9dcfb2d70fa55c799348c064e65088f908a8928c"
GROWTH_BASE = "980bcc94bc2a0f94ce835a5550f9db2633d39f85"
FIRST_COMPOSITE = "18ccac527cce59ec9c4cc2c3546135f75de126af"


def git(*args):
    return subprocess.check_output(["git", *args])


def prepare(source, live, dst):
    for sha in (source, live):
        if not re.fullmatch("[0-9a-f]{40}", sha):
            raise ValueError("Expected immutable Git revisions")
    # Never assume a foreign release has the same production overlays.
    for ancestor, revision in ((FIRST_COMPOSITE, live), (live, source)):
        subprocess.run(["git", "merge-base", "--is-ancestor", ancestor, revision], check=True)
    if dst.exists():
        raise ValueError("Build destination must be new")
    git("worktree", "add", "--quiet", "--detach", str(dst), source)
    differences = git("diff", "--name-only", "--no-renames", "-z", MAIN_BASE, GROWTH_BASE, "--", "веб").decode().split("\0")
    for name in filter(None, differences):
        if name.startswith(("веб/.claude/", "веб/docs/", "веб/memory/")) or name == "веб/DEV_PLAN.md":
            continue
        original = git("ls-tree", MAIN_BASE, "--", name)
        branch = git("ls-tree", GROWTH_BASE, "--", name)
        current = git("ls-tree", source, "--", name)
        if current == branch:
            continue
        if current != original:
            raise ValueError("Resolve independent release-branch edits before shipping: " + name)
        path = dst / name
        if branch:
            subprocess.run(["git", "-C", str(dst), "restore", "--source=" + GROWTH_BASE, "--worktree", "--", name], check=True)
        else:
            path.unlink()


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("source")
    cli.add_argument("live")
    cli.add_argument("destination", type=Path)
    args = cli.parse_args()
    prepare(args.source, args.live, args.destination.resolve())
