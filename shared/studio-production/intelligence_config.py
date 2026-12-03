"""Web-owned, versioned search settings and one durable handoff to the Studio worker."""
import contextlib
import datetime as dt
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import re
import tempfile
from uuid import UUID

IDS = tuple(f"R{i:02}" for i in range(1, 16))
SOURCES = ("instagram", "shorti", "later", "creative_center", "tiktok", "youtube", "trari", "viralhooks", "open_web")
PLATFORMS = ("instagram", "tiktok", "youtube")
BOUNDS = {
    "target_count": (1, 50), "min_views_for_popularity": (1, 10**10),
    "views_24h": (1, 10**10), "views_72h": (1, 10**10), "views_7d": (1, 10**10),
    "relative_min_views": (1, 10**10), "max_total_crew": (1, 5),
    "min_actors": (0, 5), "max_actors": (0, 5), "max_shooting_minutes": (1, 20),
    "max_duration_seconds": (1, 20), "max_cuts": (0, 2), "max_difficulty": (1, 5),
    "max_queries": (1, 100), "max_retries": (0, 10),
}
OVERRIDES = {
    "target_count",
    "max_actors", "min_actors", "max_total_crew", "max_shooting_minutes", "max_duration_seconds",
    "max_cuts", "max_difficulty", "min_views_for_popularity", "freshness_windows_days",
    "humor_tags", "platforms", "sources", "languages", "countries", "meme_insert_required",
}
CURRENT = ".reels-intelligence-settings.json"
REQUEST = ".reels-intelligence-request.json"
VERSIONS = ".reels-intelligence-versions"
TERMINAL = {"ready", "empty", "partial", "failed", "error", "blocked", "unavailable", "auth_required",
            "succeeded", "completed", "live_search_unavailable", "quota", "cancelled"}


class ConfigError(Exception):
    def __init__(self, code="invalid_intelligence_settings", status=422):
        self.code, self.status = code, status


def check(condition, code="invalid_intelligence_settings", status=422):
    if not condition:
        raise ConfigError(code, status)


def integer(value, lo, hi):
    return type(value) is int and lo <= value <= hi


def sequence(value, predicate, maximum, minimum=0):
    return (type(value) is list and minimum <= len(value) <= maximum and all(predicate(x) for x in value)
            and len(set(value)) == len(value))


def string(value, size):
    return isinstance(value, str) and 0 < len(value.strip()) <= size and "\x00" not in value


def digest(value):
    raw = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(raw.encode()).hexdigest()


def versioned(settings):
    settings = {k: v for k, v in settings.items() if k not in {"revision", "prompt_version"}}
    return {**settings, "revision": digest(settings), "prompt_version": digest([settings["prompts"], settings["profiles"]])}


TOPIC_SCOPE = "Ищи юмор об Армении, армянах, армянском языке, быте и диаспоре. Армянский контекст должен быть в шутке оригинала и подтверждаться цитатой из этого ролика."
OLD_SCOPE = "Не ограничивай поиск армянской тематикой."
OLD_R15 = "а также универсальный юмор про изучение языков, двуязычие и культурные различия"
NEW_R15 = "в которых юмор связан с армянским языком, двуязычием или культурой Армении"


def apply_topic_policy(settings):
    """Upgrade current settings in memory. Historical prompt revisions remain byte-for-byte accessible."""
    if settings.get("topic_policy") == "armenian_humor_v1":
        return settings
    def scope(prompt, limit):
        prompt = prompt.replace(OLD_SCOPE, "").replace(OLD_R15, NEW_R15).strip()
        # A full-length custom prompt is kept verbatim; the worker enforces the scope separately.
        combined = TOPIC_SCOPE + "\n" + prompt
        return combined if len(combined) <= limit else prompt

    prompts = {**settings["prompts"], "system": scope(settings["prompts"]["system"], 18000)}
    profiles = []
    for profile in settings["profiles"]:
        queries = []
        for q in profile["queries"]:
            prefix = "армянский юмор " if re.search("[а-яё]", q, re.I) else "Armenian comedy "
            if not re.search(r"armen|армян|армени|հայ", q, re.I) and len(prefix + q) <= 220:
                q = prefix + q
            queries.append(q)
        profiles.append({**profile, "prompt":scope(profile["prompt"],12000), "queries":list(dict.fromkeys(queries))})
    return versioned({**settings, "prompts":prompts, "profiles":profiles, "topic_policy":"armenian_humor_v1"})


def load_defaults(repo):
    base = repo / "shared/studio-production/reels-intelligence"
    settings = json.loads((base / "defaults.json").read_bytes())
    settings["prompts"] = {name: (base / (name + ".md")).read_text().strip() for name in ("system", "writer", "director")}
    for profile in settings["profiles"]:
        profile["prompt"] = (base / (profile["id"] + ".md")).read_text().strip()
    return apply_topic_policy(settings)


def read_json(path, default=None, *, limit=8 * 1024**2):
    try:
        if path.is_symlink() or path.stat().st_size > limit:
            raise ValueError("Invalid Studio data file")
        return json.loads(path.read_bytes())
    except FileNotFoundError:
        return default


def load_settings(root, repo, revision=None):
    folder = Path(root) / "cards"
    if revision is None:
        saved = read_json(folder / CURRENT)
    else:
        check(isinstance(revision, str) and re.fullmatch("[0-9a-f]{64}", revision))
        saved = read_json(folder / VERSIONS / (revision + ".json"))
        if saved is None:
            saved = read_json(Path(root) / "scout" / VERSIONS / (revision + ".json"))
    if saved is None:
        saved = load_defaults(Path(repo))
    if revision is not None:
        check(saved["revision"] == revision, "intelligence_revision_missing", 404)
    return saved if revision is not None else apply_topic_policy(saved)


def validate(settings, defaults):
    check(set(settings) - {"topic_policy"} == set(defaults) - {"topic_policy"})
    check(settings.get("topic_policy", "armenian_humor_v1") == "armenian_humor_v1")
    for k, (lo, hi) in BOUNDS.items():
        check(integer(settings[k], lo, hi))
    factor = settings["relative_multiplier"]
    check(type(factor) in (int, float) and math.isfinite(factor) and 1 <= factor <= 1000)
    check(settings["timezone"] == "Europe/Moscow" and isinstance(settings["schedule_time"], str)
          and re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", settings["schedule_time"]))
    check(sequence(settings["schedule_days"], lambda v: integer(v, 1, 7), 7))
    windows = settings["freshness_windows_days"]
    check(sequence(windows, lambda n: integer(n, 1, 30), 30, 1) and windows == sorted(windows))
    check(sequence(settings["profile_ids"], lambda x: x in IDS, 15, 1))
    check(sequence(settings["platforms"], lambda x: x in PLATFORMS, 3, 1))
    check(sequence(settings["sources"], lambda x: x in SOURCES, len(SOURCES), 1))
    check(settings["priority_platform"] in settings["platforms"])
    for key in ("humor_tags", "countries", "languages"):
        check(sequence(settings[key], lambda x: string(x, 60), 40, 1 if key == "languages" else 0))
    check(settings["meme_insert_required"] is None or type(settings["meme_insert_required"]) is bool)
    check(settings["min_actors"] <= min(settings["max_total_crew"], settings["max_actors"]))
    prompts = settings["prompts"]
    check(isinstance(prompts, dict) and set(prompts) == {"system", "writer", "director"} and
          all(string(v, 18000) for v in prompts.values()))
    profiles = settings["profiles"]
    check(isinstance(profiles, list) and len(profiles) == 15 and all(isinstance(p, dict) for p in profiles))
    check(sorted(p.get("id", "") for p in profiles if isinstance(p.get("id"), str)) == list(IDS))
    keys = set(defaults["profiles"][0])
    for p in profiles:
        check(set(p) == keys and string(p["label"], 80) and string(p["prompt"], 12000))
        check(integer(p["min_actors"], 0, 5) and integer(p["max_actors"], p["min_actors"], 5))
        check(integer(p["min_cuts"], 0, 2) and integer(p["max_cuts"], p["min_cuts"], 2))
        check(integer(p["max_difficulty"], 1, 5))
        check(p["meme_insert_required"] is None or type(p["meme_insert_required"]) is bool)
        check(sequence(p["queries"], lambda q: string(q, 220), 40, 1))
    check(len(json.dumps(settings, ensure_ascii=False).encode()) < 330000, "intelligence_settings_too_large", 413)


def compatible(settings):
    choices = [p for p in settings["profiles"] if p["id"] in settings["profile_ids"]]
    return any(max(settings["min_actors"], p["min_actors"]) <= min(settings["max_actors"], settings["max_total_crew"], p["max_actors"])
               and p["min_cuts"] <= settings["max_cuts"]
               and (settings["meme_insert_required"] is None or p["meme_insert_required"] in (None, settings["meme_insert_required"]))
               for p in choices)


@contextlib.contextmanager
def locked(folder):
    folder.mkdir(parents=True, exist_ok=True, mode=0o2750)
    with (folder / ".reels-intelligence.lock").open("a+") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield


def write(path, value):
    fd, name = tempfile.mkstemp(dir=path.parent, prefix=".intel-write-")
    try:
        with os.fdopen(fd, "w") as out:
            os.fchmod(out.fileno(), 0o640)
            json.dump(value, out, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
            out.flush()
            os.fsync(out.fileno())
        os.replace(name, path)
        directory = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        Path(name).unlink(missing_ok=True)


def remember(folder, config):
    history = folder / VERSIONS
    history.mkdir(exist_ok=True, mode=0o2750)
    path = history / (config["revision"] + ".json")
    if not path.exists():
        write(path, config)


def remember_worker_settings(root, current):
    # The web owns cards/; the worker stores unmodified scheduled settings alongside its own editions.
    remember(Path(root) / "scout", current)


SUMMARY_FIELDS = (
    "requestId", "runId", "status", "slotAt", "startedAt", "completedAt", "lastAttemptAt", "lastSuccessAt",
    "deliveredCount", "targetCount", "updatedCount", "reserveCount", "hypothesisCount", "reason", "shortfall_reason",
    "prompt_version", "settings_revision", "sourceChecks", "queries", "rejections",
)


def run_summary(run):
    # Details are available per edition. Keep the index cheap to poll even with many failed checks.
    result = {}
    for key in SUMMARY_FIELDS:
        if key not in run:
            continue
        value = run[key]
        if key in ("sourceChecks", "queries", "rejections"):
            value = value[:3] if isinstance(value, list) else value
            if len(json.dumps(value).encode()) > 2500:
                continue
        result[key] = value[:1000] if isinstance(value, str) else value
    return result


def read_runs(root):
    scout = root / "scout"
    history = read_json(scout / "intelligence-runs.json", [], limit=64 * 1024**2)
    status = read_json(scout / "status.json", {})
    # Older Thursday/Saturday receipts belong to a different discovery policy.
    if status.get("schedule") and not history and not status.get("requestId") and not status.get("prompt_version"):
        status = {}
    req = read_json(root / "cards" / REQUEST, {})
    req_id = req.get("requestId")
    finished = (any(r.get("requestId") == req_id and r.get("status") not in ("queued", "running", "retrying") for r in history) or
                (status.get("requestId") == req_id and status.get("status") in TERMINAL))
    pending = {"requestId": req_id, "requestedAt": req["requestedAt"]} if req_id and not finished else None
    return {"runs": [run_summary(r) for r in history[:100]], "status": status, "pending": pending}


def read_edition(root, run_id):
    # Both worker id forms are safe single filename components, independent of history retention.
    check(isinstance(run_id, str) and re.fullmatch(
        r"(?:scheduled-\d{4}-\d{2}-\d{2}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})", run_id),
        "not_found", 404)
    edition = read_json(root / "scout" / "intelligence-editions" / (run_id + ".json"))
    check(isinstance(edition, dict) and (edition.get("run_id") or edition.get("summary", {}).get("runId")) == run_id, "not_found", 404)
    return edition


def config_operation(params, root, repo, resolve_tags=None):
    op = params["op"]
    if op == "intelligenceReadSettings":
        return load_settings(root, repo)
    if op == "intelligenceReadRuns":
        return read_runs(root)
    if op == "intelligenceReadEdition":
        return read_edition(root, params.get("runId"))
    folder = root / "cards"
    with locked(folder):
        current = load_settings(root, repo)
        defaults = load_defaults(repo)
        if op == "intelligenceSaveSettings":
            check(params.get("expectedRevision") == current["revision"], "intelligence_settings_changed", 409)
            patch = params.get("settings")
            check(isinstance(patch, dict) and not ({"revision", "prompt_version"} & set(patch)))
            config = {**current, **patch}
            validate(config, defaults)
            check(compatible(config), "intelligence_filter_conflict")
            config = versioned(config)
            remember(folder, current)
            remember(folder, config)
            write(folder / CURRENT, config)
            return config
        check(op == "intelligenceStart", "not_found", 404)
        request_id = params.get("requestId")
        try:
            check(isinstance(request_id, str) and str(UUID(request_id, version=4)) == request_id)
        except ValueError as e:
            raise ConfigError() from e
        ledger = folder / ".reels-intelligence-receipts"
        ledger.mkdir(exist_ok=True, mode=0o2700)
        receipt = read_json(ledger / request_id)
        if receipt:
            return {**receipt, "state": "existing"}
        runs = read_runs(root)
        last_request = read_json(folder / REQUEST, {})
        if last_request.get("requestId") == request_id:
            receipt = {k: last_request[k] for k in ("requestId", "requestedAt")}
            write(ledger / request_id, receipt)
            return {**receipt, "state": "existing"}
        if runs["pending"]:
            write(ledger / request_id, runs["pending"])
            return {**runs["pending"], "state": "existing"}
        status = runs["status"]
        if status.get("status") in ("queued", "running", "retrying") and status.get("requestId"):
            receipt = {"requestId": status["requestId"], "requestedAt": status.get("lastAttemptAt")}
            write(ledger / request_id, receipt)
            return {**receipt, "state": "existing"}
        overrides = params.get("overrides", {})
        check(isinstance(overrides, dict) and set(overrides) <= OVERRIDES)
        config = {**current, **overrides, "profile_ids": params.get("profile_ids", current["profile_ids"])}
        if isinstance(overrides.get("platforms"), list) and config["platforms"] and config["priority_platform"] not in config["platforms"]:
            config["priority_platform"] = config["platforms"][0]
        validate(config, defaults)
        check(compatible(config), "intelligence_filter_conflict")
        tags = params.get("tags", [])
        check(sequence(tags, lambda t: string(t, 60), 32))
        if resolve_tags:
            tags = resolve_tags(tags)
            config["humor_tags"] = resolve_tags(config["humor_tags"])
            if "humor_tags" in overrides:
                overrides = {**overrides, "humor_tags": config["humor_tags"]}
        # The revision identifies the saved settings; overrides belong solely to this run.
        receipt = {"requestId":request_id, "requestedAt":dt.datetime.now(dt.timezone.utc).isoformat()}
        remember(folder, current)
        write(folder / REQUEST, {**receipt, "settings":config, "tags":tags, "profile_ids":config["profile_ids"], "overrides":overrides})
        write(ledger / request_id, receipt)
        return {**receipt, "state":"queued"}
