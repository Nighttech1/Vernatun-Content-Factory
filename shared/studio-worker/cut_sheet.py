"""Optional exact cut sheet for straight cuts with synchronous sound."""
import re
from decimal import Decimal

from runtime import Failure


def exact_cut(notes, assets):
    rows = [s.strip() for s in notes.splitlines() if s.strip()]
    if not rows or rows[0].casefold() != "смонтируй по монтажному листу":
        return None
    clips, captions, hook = [], [], None
    music = None
    total = Decimal(0)
    for row in rows[1:]:
        fields = [s.strip() for s in row.split("|")]
        if len(fields) not in (3,4) or not all(re.fullmatch(r"\d{1,3}(?:[.,]\d{1,3})?", s) for s in fields[1:3]):
            raise Failure("invalid_result")
        start, end = [Decimal(s.replace(",",".")) for s in fields[1:3]]
        if end <= start or end > 600:
            raise Failure("invalid_result")
        interval = {"start":float(start),"end":float(end)}
        mute = len(fields)==4 and fields[3].casefold()=="без звука" and fields[0].casefold() not in {"хук","титр","музыка","хук уикенд по центру"}
        framing = re.fullmatch(r"центр (\d{1,2})%",fields[3].casefold()) if len(fields)==4 else None
        if len(fields) == 4 and not mute and not framing:
            label, text = fields[0].casefold(), fields[3]
            if label=="музыка" and music is None:
                tracks=[a for a in assets if a["role"]=="music" and a["name"]==text and str(a.get("rights") or "").strip()]
                if len(tracks)!=1:
                    raise Failure("waiting_material")
                music={**interval,"assetId":tracks[0]["id"],"gain":.42}
                continue
            if label not in ("хук","титр","хук уикенд по центру") or not 1 <= len(text) <= 110:
                raise Failure("invalid_result")
            cue = {**interval, "text":text}
            if label=="хук уикенд по центру" and hook is None:
                hook={**cue,"center":True,"text":text.replace(r"\n","\n")}
                if hook["text"].count("\n")>4:
                    raise Failure("invalid_result")
            elif label == "хук" and hook is None:
                hook = cue
            elif label == "титр" and len(captions) < 30:
                captions.append({**cue,"role":"body"})
            else:
                raise Failure("invalid_result")
            continue
        pool = [a for a in assets if a["role"]=="video" and a.get("name")==fields[0]]
        if len(pool)!=1 or float(end) > ((pool[0].get("metadata") or {}).get("duration") or 0):
            raise Failure("waiting_material")
        if (end-start)*24 < 1:
            raise Failure("invalid_result")
        clips.append({**interval, "assetId":pool[0]["id"],"role":"main","zoom":1,"mute":mute})
        if framing:
            clips[-1]["focusX"]=int(framing[1])/100
        total += end-start
    if not 1 <= len(clips) <= 100 or total>600 or any(c["end"] > float(total) for c in [hook,music,*captions] if c):
        raise Failure("invalid_result")
    return {"edit":{"clips":clips, "captions":captions, "hook":hook,**({"music":music} if music else {})}}
