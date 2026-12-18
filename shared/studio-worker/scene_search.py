"""Look up public scene candidates. A search hit is never a staged asset."""
import re
from http.client import HTTPException
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def read_results(url):
    with build_opener(NoRedirect()).open(Request(url, headers={
        "User-Agent": "VernatunStudio/1.0 (https://vernatunspeakclub.com; scene research)",
        "Accept-Language": "ru,en;q=0.8",
    }), timeout=5) as response:
        return response.read(1_500_000).decode("utf-8", "replace")


def scene_note(query, message, guard):
    # Only a public film title / quote from the current request may leave the card.
    # Never send history, source names, links, filenames, usernames or contact data.
    if not isinstance(query, str) or not query.strip():
        return ""
    query = " ".join(query.split())
    fallback = "Внешняя сцена не добавлена. Для поиска нужны название фильма или реплика."
    if (not re.fullmatch(r"[а-яА-ЯёЁa-zA-Z0-9 «»'!?-]{3,96}", query)
            or re.search(r"\d{5}|[a-zA-Z0-9]{20}", query)):
        return fallback
    words = lambda s: re.findall(r"[а-яёa-z0-9]+", s.casefold())
    allowed = set(words(re.sub(r"\S*[@/_\\]\S*|\S+\.\w+", " ", message)))
    if not words(query) or not set(words(query)) <= allowed:
        return fallback
    url = "https://www.youtube.com/results?" + urlencode({"search_query": query})
    guard()
    try:
        page = read_results(url)
    except (OSError, HTTPException, ValueError):
        page = ""
    guard()
    # Only IDs in normal video results, no links or text from descriptions.
    ids = dict.fromkeys(re.findall(r'"videoRenderer"\s*:\s*\{\s*"videoId"\s*:\s*"([\w-]{11})"', page, re.ASCII))
    if not ids:
        return "Вставка не добавлена. Получить список видео не удалось. [Поиск на YouTube](" + url + ")"
    links = [f"[Видео {i}](https://www.youtube.com/watch?v={uid})" for i,uid in enumerate(list(ids)[:3], 1)]
    return "Варианты на YouTube для сверки сцены и звука — " + " · ".join(links) + ". Вставка пока не добавлена."
