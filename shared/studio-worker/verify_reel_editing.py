"""A real editing turn in an isolated, empty production-format store."""
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from insert_material import make_insert
from worker import Queue

REPO = Path(__file__).resolve().parents[2]
MESSAGE = ("Напиши сценарий в Markdown про армянское прощание, добавь два кадра в план съёмки. "
           "Найди на Wikimedia Commons видео, где чёрно-белая кошка пьёт из лужи; "
           "используй запрос cat drinks puddle. Добавь ролик в исходники как перебивку. "
           "Если подходящего видео нет, сделай и добавь оригинальную анимированную мем-вставку про долгое прощание.")


def require(value, reason):
    if not value:
        raise RuntimeError(reason)


def decoded_seconds(source):
    probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_name:format=duration",
                            "-of", "json", str(source)], capture_output=True, check=True, timeout=15)
    media = json.loads(probe.stdout)
    require(any(s["codec_name"] == "h264" for s in media["streams"])
            and float(media["format"]["duration"]) > 0, "invalid_insert")
    subprocess.run(["ffmpeg", "-v", "error", "-xerror", "-nostdin", "-i", str(source),
                    "-map", "0:v:0", "-f", "null", "-"], check=True, capture_output=True, timeout=45)
    return round(float(media["format"]["duration"]), 2)


def verify(store_path, temporary):
    root = temporary / "isolated-data"
    card_id = "smoke-" + str(uuid4())
    # Even a regression in MP4 archival cannot write to the owner's Drive.
    os.environ.update(STUDIO_PRODUCTION_ROOT=str(root), STUDIO_REPO_ROOT=str(REPO),
                      STUDIO_DRIVE_CONFIG=str(temporary / "no-drive.json"))
    queue = Queue(root, temporary / "attempts")
    store_env = {"PATH": "/usr/bin:/bin", "STUDIO_PRODUCTION_ROOT": str(root), "STUDIO_REPO_ROOT": str(REPO)}

    def store(op, **fields):
        payload = {"op": op, "cardId": card_id, **fields}
        call = subprocess.run([sys.executable, "-B", str(store_path)], input=json.dumps(payload),
                              text=True, capture_output=True, timeout=35, check=True, env=store_env)
        result = json.loads(call.stdout)
        require("error" not in result, op + "_" + str(result.get("error")))
        return result

    store("create", id=card_id, title="Проверка монтажной", format="custom-reels", brief="", links=[])
    request_id = str(uuid4())
    sent = store("sendEditChat", requestId=request_id, message=MESSAGE)
    job_id = sent["turns"][0]["id"]
    require(queue.attempt(root / "queue" / (job_id + ".json")), "did_not_process")
    turn = store("readEditChat")["turns"][0]
    require(turn["status"] == "succeeded", "worker_" + str(turn.get("errorCode") or turn["status"]))
    require(turn["model"] and turn["planStatus"] == "applied", "script_not_applied")
    plan = store("readShootPlan")
    markdown = store("readShootPlanMarkdown")["markdown"]
    require(plan["revision"] == 1 and plan["script"].strip() and plan["shots"]
            and plan["script"].strip() in markdown and "- [ ]" in markdown, "invalid_document")
    require(store("sendEditChat", requestId=request_id, message=MESSAGE)["turns"][0]["id"] == job_id,
            "chat_replay")
    require(store("readShootPlan") == plan, "unstable_document")
    card = store("card")
    require(len(card["assets"]) == 1, "insert_not_visible_in_sources")
    asset = card["assets"][0]
    require(asset["url"] and asset["mime"] == "video/mp4", "missing_preview")
    local = store("file", id=asset["id"], name=None)
    source = (root / local["relative"]).resolve()
    require(source.is_relative_to(root) and source.is_file(), "wrong_playback_path")
    result = json.loads((root / "results" / (job_id + ".json")).read_text())["result"]["data"]
    receipt = result["insertMaterial"]
    require(receipt["sha256"] == hashlib.sha256(source.read_bytes()).hexdigest(), "wrong_playback_bytes")
    duration = decoded_seconds(source)
    # Distinguish a successful local fallback from a demonstrated external
    # download. Test acquisition separately when the model used another query.
    if receipt["provider"] == "Wikimedia Commons":
        require(receipt.get("sourceUrl"), "missing_commons_attribution")
        found_seconds = duration
    else:
        work = temporary / "external"
        (work / "inputs").mkdir(parents=True)
        found, _ = make_insert(work, {"mode":"find", "title":"Кошка пьёт воду", "query":"cat drinks puddle", "captions":[]},
                               lambda: None)
        require(found and found["provider"] == "Wikimedia Commons" and found.get("sourceUrl"),
                "external_clip_not_found")
        external = work / "output/insert.mp4"
        require(hashlib.sha256(external.read_bytes()).hexdigest() == found["sha256"], "wrong_external_digest")
        found_seconds = decoded_seconds(external)
    print("STUDIO_REEL_EDITING_OK=" + json.dumps({
        "model": turn["model"], "scenarioRevision": plan["revision"], "shots": len(plan["shots"]),
        "chatInsertProvider": receipt["provider"], "decodedSeconds": duration, "commonsDecodedSeconds": found_seconds,
        "preview": True, "driveEnrollmentHelper": (REPO / "scripts/studio/connect-drive.py").is_file(),
    }), flush=True)


if __name__ == "__main__":
    try:
        with TemporaryDirectory(prefix="vernatun-edit-verification-") as temp:
            verify(Path(sys.argv[1]), Path(temp))
    except RuntimeError as error:
        print("STUDIO_REEL_EDITING_FAILED=" + str(error), file=sys.stderr)
        sys.exit(1)
