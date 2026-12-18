"""Local process supervision and subscription-only inference for the studio."""
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import tempfile
import threading
import time


MESSAGES = {
    "search_source_denied":"Поисковый запрос обратился к источнику вне разрешённых публичных площадок.",
    "live_search_unavailable":"Исполнитель не подтвердил использование живого веб-поиска.",
    "search_budget":"Исчерпан лимит поисковых запросов разведки.",
    "dictation_space":"Недостаточно места для распознавания голоса. Запись можно прослушать и повторить позже.",
    "no_dictation_speech":"Не удалось разобрать речь. Запишите голос ещё раз.",
    "invalid_recording":"Не удалось распознать аудиофайл. Запишите голос ещё раз.",
    "dictation_too_long":"Запишите пожелание длительностью до двух минут.",
    "drive_unavailable": "Google Диск недоступен или рабочая папка не закрыта. Передача будет повторена.",
    "drive_not_connected": "Google Диск студии не подключён. После подключения проверка продолжится автоматически.",
    "drive_public_access": "Google Диск не разрешает чтение или скачивание по ссылке. Проверьте права доступа или загрузите файлы напрямую.",
    "drive_public_changed": "Исходник на Google Диске изменился. Добавьте актуальную версию файла заново.",
    "drive_source_invalid": "Проверьте ссылку и доступ студии. Файл или папка должны находиться в разрешённой папке исходников Google Диска.",
    "drive_folder_limit": "Разделите исходники на папки до 32 медиафайлов и добавьте их отдельно.",
    "drive_folder_ambiguous": "Не удалось выбрать одну папку. Пришлите точную ссылку Google Диска на папку с исходниками.",
    "drive_folder_missing": "Не нашла папку с таким названием в incoming. Проверьте название или пришлите точную ссылку на папку.",
    "drive_folder_empty": "В этой папке нет поддерживаемых видео, аудио или фотографий JPEG, PNG, WebP. Если они во вложенной папке, добавьте ссылку на неё.",
    "invalid_job": "Некорректное задание или привязка файла к карточке.",
    "chat_format": "Не удалось прочитать ответ руководителя Reels. Нажмите «Повторить».",
    "chat_plan": "В ответе нет полного сценария. Сценарий и отметки о съёмке не изменены. Нажмите «Повторить».",
    "chat_takes": "Не удалось проверить дубли и их таймкоды. Сценарий и отметки о съёмке не изменены. Нажмите «Повторить».",
    "chat_size": "План съёмки слишком большой. Попросите сократить описания дублей или разбить сценарий на части.",
    "invalid_result": "Результат не прошёл проверку контракта этапа.",
    "auth_required": "Войдите через ChatGPT под отдельным пользователем Content Worker.",
    "astra_unavailable": "GPT-6.2 Astra High недоступна исполнителю с текущей подпиской. Проверьте доступ к модели и версию Codex CLI.",
    "model_unavailable": "Модель временно недоступна. Исполнитель повторит попытку в пределах лимита.",
    "quota": "Достигнут лимит подписки ChatGPT. Повторите после восстановления лимита.",
    "timeout": "Превышено отведённое этапу время.",
    "sandbox_unavailable": "Изоляция исполнителя не прошла проверку. Требуется проверка установки.",
    "engine_unavailable": "Требуемый движок или его модель недоступны.",
    "waiting_material": "Для этапа нужен исходник, расшифровка или результат предыдущего этапа.",
    "approval_required": "Для передачи нужен принятый мастер с совпадающей контрольной суммой.",
    "cancelled": "Задание отменено.",
    "disk_space": "Недостаточно места на монтажном томе.",
    "interrupted": "Исполнение было прервано. Исходники сохранены.",
    "worker_error": "Сбой исполнителя. Проверьте состояние сервиса и повторите задание.",
}


class Failure(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(MESSAGES[code])


def read_json(path, limit=2_000_000):
    if path.is_symlink() or not stat.S_ISREG(path.stat().st_mode) or path.stat().st_size > limit:
        raise Failure("invalid_job")
    with path.open("rb") as file:
        return json.load(file)


def atomic_json(path, value):
    fd, tmp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf8") as file:
            os.fchmod(file.fileno(), 0o640)
            json.dump(value, file, ensure_ascii=False, allow_nan=False)
            file.flush()
            os.fsync(file.fileno())
        os.replace(tmp, path)
        sync_dir(path.parent)
    finally:
        Path(tmp).unlink(missing_ok=True)


def sync_dir(path):
    fd = os.open(path, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def checked_file(base, *parts):
    path = base
    for part in parts:
        if not isinstance(part, str) or not part or part in (".", "..") or "/" in part or "\0" in part:
            raise Failure("invalid_job")
        path = path / part
        if path.is_symlink():
            raise Failure("invalid_job")
    if not path.is_file():
        raise Failure("waiting_material")
    return path


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def run(argv, cwd, guard, *, data=b"", env=None, timeout=120, error="engine_unavailable", events=None):
    """Drain both pipes concurrently, bounding resident output even for verbose encoders."""
    clean = env or {"PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8"}
    stdout, stderr = bytearray(), bytearray()
    event_errors = []
    def trace(pipe, buf):
        with pipe:
            for raw in iter(lambda: pipe.readline(2_000_001), b""):
                buf.extend(raw[-8192:])
                del buf[:-32768]
                if not event_errors:
                    try:
                        events(raw)
                    except Failure as exc:
                        event_errors.append(exc)
    def drain(pipe, buf):
        with pipe:
            while chunk := pipe.read(32768):
                buf.extend(chunk)
                if len(buf) > 2_000_000:
                    del buf[:-2_000_000]

    with tempfile.TemporaryFile() as stdin:
        stdin.write(data)
        stdin.seek(0)
        try:
            child = subprocess.Popen(argv, stdin=stdin, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                     cwd=cwd, env=clean, start_new_session=True, close_fds=True)
        except OSError as exc:
            raise Failure(error) from exc
        threads = [threading.Thread(target=trace if events else drain, args=(child.stdout, stdout), daemon=True),
                   threading.Thread(target=drain, args=(child.stderr, stderr), daemon=True)]
        for thread in threads:
            thread.start()
        try:
            end = time.monotonic() + timeout
            while child.poll() is None:
                if event_errors:
                    raise event_errors[0]
                guard()
                if time.monotonic() >= end:
                    raise Failure("timeout")
                time.sleep(0.15)
        finally:
            # Include grandchildren even when the original command has already exited.
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            child.wait()
            for thread in threads:
                thread.join(timeout=3)
    if event_errors:
        raise event_errors[0]
    return child.returncode, bytes(stdout), bytes(stderr)


def checked_run(*args, error="engine_unavailable", **kwargs):
    rc, out, _ = run(*args, error=error, **kwargs)
    if rc:
        raise Failure(error)
    return out


def configured_loopback_proxy():
    proxy = os.environ.get("STUDIO_CODEX_PROXY")
    if proxy:
        from urllib.parse import urlsplit
        try:
            url = urlsplit(proxy)
            valid = (url.scheme in ("http", "https") and url.hostname in ("127.0.0.1", "::1")
                     and url.port and not url.username and not url.password
                     and not url.path.strip("/") and not url.query and not url.fragment)
        except ValueError:
            valid = False
        if not valid:
            raise Failure("sandbox_unavailable")
    return proxy


def subscription_env(home):
    if (home.is_symlink() or not home.is_dir() or home.stat().st_uid != os.getuid()
            or home.stat().st_mode & 0o077 or not home.is_absolute()):
        raise Failure("auth_required")
    env = {"CODEX_HOME": str(home), "HOME": str(home.parent), "LANG": "C.UTF-8",
            "PATH": "/usr/local/bin:/usr/bin:/bin"}
    proxy = configured_loopback_proxy()
    if proxy:
        env.update(HTTP_PROXY=proxy, HTTPS_PROXY=proxy, NO_PROXY="localhost,127.0.0.1,::1")
    return env


def subscription_session(work, guard):
    binary = os.environ.get("STUDIO_CODEX_BIN", "/usr/local/bin/codex")
    home = Path(os.environ.get("CODEX_HOME", "/var/lib/vernatun-worker-private/codex"))
    env = subscription_env(home)
    if work.is_relative_to(home) or home.is_relative_to(work):
        raise Failure("sandbox_unavailable")
    rc, out, err = run([binary, "login", "status"], work, guard, env=env, timeout=15)
    if rc or b"logged in using chatgpt" not in (out + err).lower():
        raise Failure("auth_required")

    return binary, home, env


# The Selectel npm launcher re-execs this native binary inside the tool sandbox.
# Grant only the executable. The announcing bot's files and credentials stay outside.
SELECTEL_CODEX_NATIVE = Path(
    "/opt/vernatun-announce/runtime/node_modules/@openai/codex-linux-x64/"
    "vendor/x86_64-unknown-linux-musl/bin/codex"
)


def sandbox_filesystem():
    rules = ['":minimal"="read"', '":workspace_roots"="read"']
    if SELECTEL_CODEX_NATIVE.is_file():
        info = SELECTEL_CODEX_NATIVE.stat()
        if (SELECTEL_CODEX_NATIVE.resolve() != SELECTEL_CODEX_NATIVE or info.st_uid != 0
                or info.st_mode & 0o022 or not info.st_mode & 0o111):
            raise Failure("sandbox_unavailable")
        rules.append(f'{json.dumps(str(SELECTEL_CODEX_NATIVE))}="read"')
    return "permissions.studio.filesystem={" + ",".join(rules) + "}"


def model_json(work, prompt, guard, *, images=(), schema=None, public_search=False,
               requested_model=None, reasoning=None, session=None, search_receipt=None):
    binary, home, env = session or subscription_session(work, guard)
    # The native sandbox must deny arbitrary host reads, including CLI credentials.
    # Probe the installed binary with this same configuration before inference.
    config = [
        'default_permissions="studio"', sandbox_filesystem(),
        'permissions.studio.network.enabled=false', 'approval_policy="never"',
        'forced_login_method="chatgpt"', 'model_provider="openai"', ('web_search="live"' if public_search else 'web_search="disabled"'),
        'shell_environment_policy.inherit="none"', 'mcp_servers={}',
    ]
    if search_receipt is not None:
        allowed=search_receipt.allowed_domains()
        if allowed:
            config.append("tools.web_search.allowed_domains="+json.dumps(allowed))
    if reasoning:
        config.append(f'model_reasoning_effort="{reasoning}"')
    opts = [arg for item in config for arg in ("-c", item)]
    with tempfile.NamedTemporaryFile(dir=work.parent) as private, tempfile.NamedTemporaryFile(dir=work) as visible:
        # An unsupported profile, missing namespace, or permissive successful run all fail closed.
        probe = ['sandbox', *opts, '-P', 'studio', '-C', str(work), '--', '/bin/sh', '-c',
                 'test -r "$1" && ! test -r "$2" && ! test -r "$3"', 'probe', visible.name, private.name, str(home / "auth.json")]
        checked_run([binary, *probe], work, guard, env=env, timeout=30, error="sandbox_unavailable")

    with tempfile.TemporaryDirectory(dir=work.parent) as control:
        final = Path(control) / "response.json"
        argv = [binary, 'exec', '--strict-config', '--ignore-user-config', '--ignore-rules',
                '--skip-git-repo-check', '--ephemeral', *opts, '-C', str(work), '-o', str(final)]
        for feature in ('shell_tool', 'unified_exec', 'apps', 'plugins', 'image_generation',
                        'browser_use', 'computer_use', 'multi_agent'):
            argv += ['--disable', feature]
        model = requested_model or os.environ.get("STUDIO_CODEX_MODEL")
        if search_receipt is not None:
            if not public_search:
                raise Failure("live_search_unavailable")
            argv.append("--json")
        if model:
            argv += ['--model', model]
        if schema:
            schema_file = Path(control) / 'schema.json'
            atomic_json(schema_file, schema)
            argv += ['--output-schema', str(schema_file)]
        for image in images:
            argv += ['--image', str(image)]
        rc, out, err = run([*argv, '-'], work, guard, env=env, data=prompt.encode(),
                           timeout=int(os.environ.get("STUDIO_MODEL_TIMEOUT", "600")),
                           **({"events": search_receipt.event} if search_receipt is not None else {}))
        if rc:
            diagnostic = (err + out).lower()
            if any(x in diagnostic for x in (b"rate limit", b"usage limit", b"quota", b"429 too many")):
                raise Failure("quota")
            if any(x in diagnostic for x in (b"unauthorized", b"401", b"log in again", b"refresh_token")):
                raise Failure("auth_required")
            if any(x in diagnostic for x in (b"unknown feature", b"unexpected argument", b"invalid config", b"unknown field")):
                raise Failure("sandbox_unavailable")
            if requested_model and any(x in diagnostic for x in (b"not supported", b"not found", b"not available", b"unsupported model")):
                raise Failure("astra_unavailable")
            raise Failure("model_unavailable")
        try:
            result = read_json(final)
        except (OSError, ValueError) as exc:
            raise Failure("invalid_result") from exc
        if not isinstance(result, dict):
            raise Failure("invalid_result")
        return result
