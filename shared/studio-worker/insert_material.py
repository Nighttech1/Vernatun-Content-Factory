"""Acquire a reusable Commons clip or render an original intertitle for the edit desk."""
import json
import math
import re
import textwrap
from urllib.error import URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from http.client import HTTPException

from production import disk_check, inspect_video, sandbox
from runtime import Failure, checked_run, sha256

MAX_INPUT = 25 * 1024 * 1024
MAX_OUTPUT = 5 * 1024 * 1024
INSERT_SCHEMA = {"type":"object","properties":{
    "mode":{"type":"string","enum":["find","find_or_create","create","scene"]},
    "query":{"type":"string"}, "title":{"type":"string"}, "captions":{"type":"array","items":{"type":"string"}}
}, "required":["mode","query","title","captions"], "additionalProperties":False}
INSTRUCTIONS = """\nЕсли владелец явно просит найти или добавить видео/мем/перебивку в исходники либо ролик, верни insertRequest:
mode=scene для конкретного фильма, сериала, цитаты или запроса поиска вставки на YouTube. В этом режиме query содержит только публичное название или реплику дословно из текущего сообщения, без личных сведений, имён файлов, описания карточки или ссылок. Никогда не подставляй вместо конкретной сцены стоковую перебивку. Поиск вернёт ссылки для сверки.
Для обычной стоковой перебивки mode=find для запроса именно найденного материала; find_or_create если можно предложить свою смешную перебивку;
create для просьбы создать собственную вставку. query — короткое конкретное описание того, что видно в сцене, на английском только для поиска на Wikimedia Commons;
title — короткое русское название; captions — 1–2 короткие русские надписи с комедийным ритмом для оригинальной перебивки.
Если владелец обсуждает идею, просит сценарий либо не просит добавить материал, верни insertRequest=null.
Не выдавай результат поиска и не сообщай об успешном добавлении: проверенный итог допишет монтажная.
"""
NETWORK_ERRORS = (URLError, HTTPException, TimeoutError, OSError, ValueError)


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def fetch(url):
    return build_opener(NoRedirects()).open(Request(url, headers={
        "User-Agent":"VernatunStudio/1.0 (https://vernatunspeakclub.com; video sourcing)",
    }), timeout=6)


def commons_clips(query, guard, *, licensed=False):
    params = {"action":"query","format":"json","formatversion":2,"generator":"search","gsrnamespace":"6","gsrlimit":"24",
              "gsrsearch":query + " filetype:video" + (" haswbstatement:P275=Q6938433" if licensed else ""),"prop":"imageinfo","iiprop":"url|mime|size|extmetadata",
              "iiextmetadatafilter":"LicenseShortName","iiextmetadatalanguage":"en"}
    guard()
    with fetch("https://commons.wikimedia.org/w/api.php?" + urlencode(params)) as response:
        raw = response.read(512 * 1024 + 1)
    if len(raw) > 512 * 1024:
        return []
    pages = json.loads(raw).get("query",{}).get("pages",[])
    clips = []
    for page in sorted(pages,key=lambda row:row.get("index",100)):
        info = (page.get("imageinfo") or [{}])[0]
        license_name = info.get("extmetadata",{}).get("LicenseShortName",{}).get("value","")
        is_video = info.get("mime") in {"video/mp4","video/webm","video/ogg"} or (
            info.get("mime") == "application/ogg" and urlsplit(str(info.get("url",""))).path.lower().endswith(".ogv"))
        if license_name not in {"Public domain","CC0","CC0 1.0"} or not is_video:
            continue
        size = info.get("size")
        url = urlsplit(info.get("url",""))
        if (url.scheme != "https" or url.netloc != "upload.wikimedia.org" or not url.path.startswith("/wikipedia/commons/")
                or url.fragment or type(size) is not int or not 0 < size <= MAX_INPUT):
            continue
        if type(page.get("pageid")) is int:
            clips.append({"url":url._replace(query="").geturl(), "bytes":size,"license":license_name,"sourceUrl":"https://commons.wikimedia.org/?curid=" + str(page["pageid"])})
    return clips


def normalize_clip(work, clip, target, guard):
    src = work/"inputs"/"commons-clip"
    disk_check(work,clip["bytes"] + MAX_OUTPUT)
    guard()
    with fetch(clip["url"]) as response, src.open("wb") as out:
        received = 0
        while block := response.read(128 * 1024):
            guard()
            received += len(block)
            if received > clip["bytes"]:
                raise ValueError("unexpected media size")
            out.write(block)
    if received != clip["bytes"]:
        raise ValueError("partial video")
    checked_run([*sandbox(work),"/usr/bin/ffmpeg","-nostdin","-v","error","-protocol_whitelist","file",
                 "-format_whitelist","mov,matroska,ogg","-max_pixels","16777216","-threads","1","-i",str(src),
                 "-map","0:v:0","-an","-t","5","-vf","scale='min(640,iw)':-2:force_original_aspect_ratio=decrease:force_divisible_by=2,fps=24",
                 "-c:v","libx264","-pix_fmt","yuv420p","-threads","1","-maxrate","1800k","-bufsize","1800k","-movflags","+faststart",
                 "-y",str(target)],work,guard,timeout=40,error="drive_source_invalid")


def create_intertitle(work, captions, target, guard):
    # All filter expressions and filenames are authored here. Caption text is a data file.
    effects = ["drawbox=x=38:y=262:w=56:h=6:color=0xf0bb5e:t=fill"]
    for i, caption in enumerate(captions):
        filename = "caption-" + str(i) + ".txt"
        (work/"inputs"/filename).write_text("\n".join(textwrap.wrap(caption,width=19)),encoding="utf-8")
        start = 1.5*i
        effects.append("drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf:"
            f"textfile={work}/inputs/{filename}:expansion=none:fontsize=35:fontcolor=white:line_spacing=6:"
            f"x=38:y='300+16*exp(-9*(t-{start}))':enable='gte(t,{start})*lt(t,{start+1.5})'")
    checked_run([*sandbox(work),"/usr/bin/ffmpeg","-nostdin","-v","error","-f","lavfi","-i",
                 "color=c=0x191626:s=480x854:r=24","-t",str(1.5*len(captions)),"-vf",",".join(effects),
                 "-threads","1","-c:v","libx264","-pix_fmt","yuv420p","-movflags","+faststart","-y",str(target)],
                work,guard,timeout=35)


def make_insert(work, request, guard, *, message=""):
    if not isinstance(request,dict):
        return None, ""
    title = " ".join(str(request.get("title","")).split())[:96] or "Вставка"
    mode = request.get("mode")
    if mode == "scene":
        from scene_search import scene_note
        return None, scene_note(request.get("query"), message, guard) or "Для поиска укажите название фильма или реплику."
    if mode not in {"find","find_or_create","create"}:
        return None,"Не удалось разобрать запрос на вставку."
    target = work/"output"/"insert.mp4"
    (work/"inputs").mkdir(exist_ok=True)
    target.parent.mkdir(exist_ok=True)
    def describe(provider, license_name, url=None):
        mime, meta = inspect_video(work,target,guard)
        size = target.stat().st_size
        duration = meta.get("duration",0)
        if mime != "video/mp4" or not 0 < size <= MAX_OUTPUT or not math.isfinite(duration) or not 0 < duration <= 5.1:
            raise Failure("invalid_result")
        return {"title":title,"provider":provider,"license":license_name,"sha256":sha256(target),
                "bytes":size,"metadata":meta,**({"sourceUrl":url} if url else {})}
    if mode != "create":
        query = " ".join(re.findall(r"[a-zA-Z0-9]+",str(request.get("query",""))))[:100]
        try:
            clips = commons_clips(query,guard) if query else []
            if query and not clips:
                clips = commons_clips(query,guard,licensed=True)
        except NETWORK_ERRORS:
            clips = []
        for clip in clips[:2]:
            try:
                normalize_clip(work,clip,target,guard)
                info = describe("Wikimedia Commons",clip["license"],clip["sourceUrl"])
                return info, "В «Исходники» добавлено найденное видео «" + title + "» из Wikimedia Commons."
            except NETWORK_ERRORS:
                continue
            except Failure as exc:
                if exc.code not in ("drive_source_invalid","invalid_result","timeout"):
                    raise
    if mode == "find":
        return None,"Подходящее видео с подтверждёнными правами найти и скачать не удалось. В «Исходники» ничего не добавлено."
    raw = request.get("captions")
    captions = [" ".join(s.split())[:80] for s in raw[:2] if isinstance(s,str) and s.strip()] if isinstance(raw,list) else []
    if not captions:
        return None,"Для видеоперебивки нужны одна или две короткие надписи."
    create_intertitle(work,captions,target,guard)
    info = describe("Студия","Оригинальная вставка")
    prefix = "Подходящее видео в поиске не нашлось. " if mode == "find_or_create" else ""
    return info,prefix + "Создана анимированная видеоперебивка «"+title+"». Она доступна в «Исходниках»."
