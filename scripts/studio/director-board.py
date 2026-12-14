"""Read or move a Vernatun content-plan card via the same workspace as its editor."""
import argparse
from http.cookiejar import CookieJar
import json
import os
import sys
from urllib.error import HTTPError, URLError
from urllib.request import HTTPCookieProcessor, HTTPRedirectHandler, Request, build_opener
from uuid import uuid4

ORIGIN = "https://content.vernatunspeakclub.com"
COLUMNS = ("task", "shooting", "development", "approval", "release")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def run(args, origin=ORIGIN):
    client = build_opener(HTTPCookieProcessor(CookieJar()), NoRedirect())

    def request(path="", data=None, csrf=None):
        headers = {"Accept": "application/json", "Origin": origin}
        if csrf:
            headers["X-Growth-CSRF"] = csrf
        if data is not None:
            headers["Content-Type"] = "application/json"
        body = None if data is None else json.dumps(data).encode()
        req = Request(origin + "/api/growth-workspace" + path, data=body, headers=headers)
        with client.open(req, timeout=30) as response:
            return json.load(response)

    if args.command == "instagram":
        try:
            summary = request("/instagram-team")
        except HTTPError as exc:
            secret = os.getenv("VERNATUN_BOARD_SECRET")
            if exc.code != 401 or not secret:
                raise
            request("/session", {"secret": secret})
            summary = request("/instagram-team")
        if not isinstance(summary, dict) or summary.get("account") != "mosarmclub.vibe" or not isinstance(summary.get("posts"), list):
            raise ValueError("Проверьте источник сводки @mosarmclub.vibe")
        return summary

    view = request()
    active = set(view["activeCardIds"])
    cards = {card["id"]: card for card in view["cards"] if card["id"] in active}
    if args.command == "list":
        return [{"id": c["id"], "column": c["column"], "title": c["title"]} for c in cards.values()]
    card = cards.get(args.card)
    if not card:
        raise ValueError("Карточка отсутствует в текущей доске")
    if card["column"] == args.to:
        return {"id": args.card, "column": args.to, "changed": False}
    if card["column"] != args.previous:
        raise ValueError("Колонка изменилась. Сверьте карточку с текущим состоянием доски.")
    if view["capabilities"]["publicDevelopment"]:
        login = {"publicDevelopment": True}
    else:
        secret = os.getenv("VERNATUN_BOARD_SECRET")
        if not secret:
            raise ValueError("Для закрытой доски требуется VERNATUN_BOARD_SECRET")
        login = {"secret": secret}
    csrf = request("/session", login)["csrfToken"]
    command = {"requestId": str(uuid4()), "expectedRevision": view["revision"], "type": "move_card",
               "cardId": args.card, "column": args.to, "beforeCardId": None}
    after = request(data=command, csrf=csrf)
    saved = next(c for c in after["cards"] if c["id"] == args.card)
    if saved["column"] != args.to or after["commandReceipt"]["requestId"] != command["requestId"]:
        raise ValueError("Сервер не подтвердил перенос карточки")
    return {"id": args.card, "column": saved["column"], "revision": after["revision"], "changed": True}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("list")
    commands.add_parser("instagram", help="Показать общую сводку @mosarmclub.vibe")
    move = commands.add_parser("move")
    move.add_argument("card")
    move.add_argument("--from", dest="previous", choices=COLUMNS, required=True)
    move.add_argument("--to", choices=COLUMNS, required=True)
    try:
        print(json.dumps(run(parser.parse_args()), ensure_ascii=False, indent=2))
    except (ValueError, HTTPError, URLError) as error:
        sys.exit(str(error))
