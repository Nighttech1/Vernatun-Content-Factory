"""Build a Studio-only change against the currently deployed application."""
import argparse
from pathlib import Path
import re
import shutil
import subprocess

BASELINE = "9dcfb2d70fa55c799348c064e65088f908a8928c"

def git(*args):
    return subprocess.check_output(["git", *args])

def prepare(source, live, dst):
    for sha in (source, live):
        if not re.fullmatch("[0-9a-f]{40}", sha):
            raise ValueError("Expected immutable Git revisions")
    if dst.exists():
        raise ValueError("Build destination must be new")
    dst.mkdir(parents=True)
    git("worktree", "add", "--quiet", "--detach", str(dst), live)
    # Do not deploy pending /growth or other projects. A changed shared file is
    # eligible only if its production and pre-Studio versions were identical.
    names = git("diff", "--name-only", "--no-renames", "-z", BASELINE, source, "--", "веб").decode().split("\0")
    for name in filter(None, names):
        if name in ("веб/next.config.ts", "веб/instrumentation.ts") or name.startswith("веб/memory/"):
            continue
        p = Path(name)
        eligible = name.startswith(("веб/app/studio/", "веб/components/studio/", "веб/app/api/studio-production/",
            "веб/lib/studio-production/", "веб/scripts/studio-production-", "веб/scripts/test-studio-production"))
        if name in ("веб/lib/growth-center/workspace-auth.ts", "веб/components/ui/glow-button.tsx"): eligible = True
        if not eligible:
            raise ValueError("Unreviewed web change in release range: "+name)
        old = git("ls-tree", BASELINE, "--", name)
        deployed = git("ls-tree", live, "--", name)
        if old != deployed:
            raise ValueError("Studio path has independent production edits: "+name)
        output = dst / p
        if git("ls-tree", source, "--", name):
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_bytes(git("show", source+":"+name))
        elif output.exists():
            output.unlink()
    # Add just the Studio registrations to the original web startup and bundle.
    registration = dst / "веб/instrumentation.ts"
    text = registration.read_text()
    anchor = "export async function register() {\n"
    if text.count(anchor) != 1 or "startProductionScheduler" in text: raise ValueError("Inspect existing startup")
    registration.write_text(text.replace(anchor, anchor + '  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {\n    const { startProductionScheduler } = await import("./lib/studio-production/server");\n    startProductionScheduler();\n  }\n'))
    config = dst / "веб/next.config.ts"
    text = config.read_text()
    anchor = '  output: "standalone",\n'
    if text.count(anchor) != 1 or "outputFileTracingIncludes" in text: raise ValueError("Inspect existing tracing config")
    config.write_text(text.replace(anchor, anchor + '  outputFileTracingIncludes: { "/api/studio-production{,/**}": ["./scripts/studio-production-store.py"] },\n'))
    # Reference profiles, scripts and assets used by local acceptance and the worker.
    for name in ("shared", "projects/vernatun", "веб/.claude/skills/reels-scriptwriter"):
        if (dst/name).exists(): shutil.rmtree(dst/name)
        with subprocess.Popen(["git","archive",source,"--",name],stdout=subprocess.PIPE) as archive:
            subprocess.run(["tar","-x","-C",str(dst)],stdin=archive.stdout,check=True)
            if archive.wait(): raise RuntimeError("Instruction export failed")

if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("source")
    cli.add_argument("live")
    cli.add_argument("destination",type=Path)
    args = cli.parse_args()
    prepare(args.source, args.live, args.destination.resolve())
