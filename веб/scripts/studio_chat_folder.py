"""Read only explicit owner directions. Model replies and file metadata never trigger imports."""
import re

URL = re.compile(r'(?<![\w./?=&-])https://drive\.google\.com/(?:drive/(?:u/\d+/)?)?folders/([A-Za-z0-9_-]{1,160})/?(?=[?#\s,.)»"\]]|$)(?:[?#][^\s»"\]]*)?',re.I)
NEGATIVE = re.compile(r'\b(?:не\s+(?:(?:нужно|надо|стоит|хочу|будем|пока)\s+)?(?:загруз|загруж|подгруз|подгруж|подключ|бери|брать|импорт|использу|добав|ищи|скач|трог|надо|нужно)|без\s+исходник|если\s+(?:напишу|скажу)|как\s+(?:мне\s+)?(?:загруз|подключ|скач|добав|найти))',re.I)
VERB = r'(?:возьми|забери|подключи|подгрузи|загрузи|скачай|добавь|импортируй|подтяни|найди|прикрепи|привяжи|обнови|используй)'
FILES = r'(?:исходники|видео|файлы|материалы|дубли|кадры)'
FOLDER = r'папк[аиеу](?:\s+(?:с\s+исходниками|исходников|с\s+видео|с\s+файлами))?'
LEAD = re.compile(rf'(?:(?:{VERB}\s+)?(?:{FILES}\s+)?(?:(?:из|в)\s+)?{FOLDER}|{FILES}\s+(?:из|в)\s+Google\s*Drive)(?:\s+на\s+(?:гугл\s*диске|Google\s*Drive))?(?:\s+под\s+названием)?\s*(?:[:=—–-]\s*)?',re.I)
ONLY = re.compile(rf'(?:(?:привет|пожалуйста|только|в карточку|в карточку рилса|из неё|из нее|с диска|с google drive|на гугл диске|по ссылке|из|в|с|и|{FOLDER}|{VERB}|{FILES})\b[\s,.!—–:-]*)+',re.I)
REFRESH = re.compile(rf'^(?:пожалуйста,?\s+)?{VERB}\s+{FILES}(?:\s+(?:из (?:этой |указанной )?папки|с (?:гугл диска|диска|google drive)|в карточку))?[.! ]*$',re.I)


def explicit(message):
    if NEGATIVE.search(message):
        return None
    links = list(URL.finditer(message))
    if links:
        if len({m[1] for m in links}) != 1:
            return {"ambiguous":True}
        rest = URL.sub("",message).strip(" ,.—–-:!")
        if rest and not re.search(rf'\b(?:{FOLDER}|{VERB}|{FILES})\b',rest,re.I):
            return None
        return {"folderId":links[0][1], "only":not rest or bool(ONLY.fullmatch(rest))}
    if '://' in message and 'drive.google.com' in message.lower():
        return None
    matches = []
    for m in LEAD.finditer(message):
        if m.start() and (message[m.start()-1].isalnum() or message[m.start()-1] in '«"“'):
            continue
        tail = message[m.end():]
        quoted = re.match(r'[«"“„]([^»"“”\n]{1,200})[»"“”]',tail)
        if quoted:
            name, end = quoted[1], m.end()+quoted.end()
        else:
            if not re.search(r'[:=—–-]|исходник|под названием|из папки|в папке|'+VERB,m[0],re.I) and message[:m.start()].strip():
                continue
            name = re.split(r'[\n;,!?]|\.(?:\s|$)|\s+и\s+(?=смонтируй|напиши|собери|распиши)',tail,maxsplit=1,flags=re.I)[0]
            end = m.end()+len(name)
        if not quoted:
            name = re.sub(r'\s+на\s+(?:гугл\s*диске|Google\s*Drive)$','',name,flags=re.I)
        name = " ".join(name.split())
        if not name or len(name)>200 or '/' in name or name in {'.','..'}:
            continue
        rest = (message[:m.start()]+" "+message[end:]).strip(" ,.—–-:!")
        matches.append({"folderName":name,"only":not rest or bool(ONLY.fullmatch(rest))})
    if len(matches)>1:
        return {"ambiguous":True}
    return matches[0] if matches else None


def requested(message, history, title):
    if REFRESH.fullmatch(message.strip()):
        for turn in reversed(history):
            ref = explicit(turn.get("message",""))
            if ref:
                return {**ref, "only":True}
        if title.strip().casefold() not in {"","новый рилс","рилс"}:
            return {"folderName":title.strip(),"only":True}
        return {"ambiguous":True}
    return explicit(message)
