"""One blind visual check of the deployed worker using disposable, unrelated media."""
import hashlib
import json
import secrets
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from reference_chat import MODEL, edit_evidence
from runtime import Failure, atomic_json, checked_run, model_json, subscription_session

COLORS = ("red", "lime", "blue", "yellow", "black", "white")
COLOR_FIELD = {"type":"string", "enum":list(COLORS)}
ANSWER = {"type":"object", "properties":{"source":COLOR_FIELD, "result":COLOR_FIELD},
          "required":["source","result"], "additionalProperties":False}


def clip(path, color):
    path.parent.mkdir(parents=True, exist_ok=True)
    checked_run(["/usr/bin/ffmpeg","-nostdin","-v","error","-f","lavfi","-i",f"color={color}:s=90x160:r=4:d=3",
                 "-threads","1","-c:v","mpeg4","-pix_fmt","yuv420p","-f","mp4",str(path)], path.parent, lambda:None, timeout=20)
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify(directory):
    # Model workspace is a sibling of the synthetic store. Neither contains any color labels.
    state, work = directory / "fixture", directory / "turn"
    work.mkdir()
    source, result = str(uuid4()), str(uuid4())
    colors = dict(zip(("source", "result"), secrets.SystemRandom().sample(COLORS, 2)))
    card = "comparison"
    src_hash = clip(state / "cards" / card / "assets" / source / "original", colors["source"])
    dst_hash = clip(state / "jobs" / result / "output" / "master.mp4", colors["result"])
    (state / "results").mkdir()
    atomic_json(state / "results" / (result + ".json"), {
        "jobId":result,"cardId":card,"type":"reel_render","status":"succeeded",
        "artifacts":[{"name":"master.mp4"}], "result":{"data":{"masterSha256":dst_hash}}})
    job = {"jobId":str(uuid4()),"type":"reel_edit_chat","cardId":card,"assetIds":[source],
           "context":{"jobId":result,"previousJobIds":[result],"links":[],
                      "assets":[{"id":source,"sha256":src_hash,"role":"footage","name":"clip.mp4","mime":"video/mp4"}]}}
    guard = lambda: None
    session = subscription_session(work, guard)
    images, groups = edit_evidence(job, state, work, guard, secrets.choice(("source","result")), 1.25)
    if not all(groups[role]["status"] == "frames" and groups[role]["frameNumbers"] for role in colors):
        raise Failure("waiting_material")
    frame_map = {role: groups[role]["frameNumbers"] for role in colors}
    if len(set(images)) != len(images) or sorted(frame_map["source"] + frame_map["result"]) != list(range(1, len(images)+1)):
        raise Failure("invalid_result")
    prompt = ("Look at the attached frames. Identify the solid background color for each video. "
              "Image numbers are one-based. Use the exact color labels in the response schema. "
              "Here is the grouping of attached images by video: " + json.dumps(frame_map))
    response = model_json(work, prompt, guard, images=images, schema=ANSWER, requested_model=MODEL, reasoning="high", session=session)
    if response != colors:
        raise Failure("invalid_result")
    print(f"STUDIO_REEL_COMPARISON_OK model={MODEL} reasoning=high "
          f"source_frames={len(frame_map['source'])} result_frames={len(frame_map['result'])} verified_roles=2")


if __name__ == "__main__":
    try:
        with TemporaryDirectory(prefix="reel-comparison-") as temporary:
            verify(Path(temporary))
    except Failure as exc:
        print("STUDIO_REEL_COMPARISON_FAILED " + exc.code, file=sys.stderr)
        raise SystemExit(1)
