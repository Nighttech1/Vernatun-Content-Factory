"""Interactive one-time enrollment under the same Unix identity as Studio."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from runtime import Failure, model_json, run, subscription_env


def main():
    home = Path(os.environ["CODEX_HOME"])
    cli = os.environ.get("STUDIO_CODEX_BIN", "/usr/local/bin/codex")
    env = subscription_env(home)
    if not sys.stdin.isatty() or not sys.stdout.isatty():
        raise SystemExit("Требуется терминал владельца.")
    rc, out, err = run([cli, "login", "status"], home.parent, lambda: None, env=env, timeout=20)
    if rc or b"logged in using chatgpt" not in (out + err).lower():
        print("Откройте адрес OpenAI из следующего сообщения и подтвердите вход в свой аккаунт ChatGPT.", flush=True)
        subprocess.run([cli, "login", "--device-auth"], env=env, cwd=home.parent, check=True)
    with tempfile.TemporaryDirectory(dir=home.parent / "attempts") as work:
        answer = model_json(Path(work), 'Return {"ready":true}.', lambda: None,
                            requested_model="gpt-6.2-astra", reasoning="high",
                            schema={"type": "object", "properties": {"ready": {"type": "boolean"}},
                                    "required": ["ready"], "additionalProperties": False})
    if answer.get("ready") is not True:
        raise SystemExit("Модель вернула неожиданный ответ. Повторите проверку.")
    print("Студия получила ответ GPT-6.2 Astra в режиме high через подписку ChatGPT.")


if __name__ == "__main__":
    try:
        main()
    except Failure as error:
        raise SystemExit(str(error))
