"""Build the existing Studio shot rows from validated camera setups and timed actions."""
import re
from decimal import Decimal

from runtime import Failure


def record(fields):
    return {"type":"object","properties":fields,"required":list(fields),"additionalProperties":False}


TEXT={"type":"string"}
SECOND={"type":"number"}
ACTION=record({"start":SECOND,"end":SECOND,"action":TEXT,"dialogue":{"type":["string","null"]}})
TAKE_FIELDS={"framing":TEXT,"angle":TEXT,"movement":TEXT,"start":SECOND,"end":SECOND,
             "actions":{"type":"array","items":ACTION}}
TAKE=record(TAKE_FIELDS)
EDIT_TAKE={"anyOf":[record({"keepId":TEXT}),record({"id":{"type":["string","null"]},**TAKE_FIELDS})]}
GUIDANCE="""Каждый дубль — одна непрерывная съёмка. Укажи framing (крупность), angle (ракурс/высота и направление)
и movement (явно «неподвижна на штативе» либо какое движение выполняет оператор).
Поля start/end — абсолютные секунды от начала ролика, с точностью до миллисекунды. Первый дубль начинается в 0;
начало следующего совпадает с концом предыдущего. Внутри каждого дубля перечисли последовательные интервалы actions:
в каждом — конкретное видимое действие или выдержанная пауза, при наличии точная реплика в dialogue.
Интервалы заполняют дубль от первой до последней секунды без пропусков, перекрытий и пустых хвостов.
Сохрани длительность согласованного сценария, его действия, реплики и последовательность. Не добавляй дубль ради одной реплики."""
SPAN=re.compile(r"^([0-9]{1,3}):([0-5][0-9](?:[.,][0-9]{1,3})?)\s*[–—-]\s*([0-9]{1,3}):([0-5][0-9](?:[.,][0-9]{1,3})?)$")


class TakeError(Failure):
    """Public code stays compatible. Only send generated positions and fixed hints to the model."""
    def __init__(self, hint):
        self.hint = hint
        super().__init__("invalid_result")


def second(value):
    if type(value) not in (int,float) or not 0<=value<3600:
        raise TakeError("Укажи время числом секунд от начала ролика.")
    value=Decimal(str(value))
    if value!=value.quantize(Decimal("0.001")):
        raise TakeError("Используй до трёх знаков после запятой.")
    return value


def stamp(value):
    minutes=int(value//60)
    secs=format(value-minutes*60,"f")
    whole,_,fraction=secs.partition(".")
    return f"{minutes:02d}:{int(whole):02d}" + ("."+fraction.rstrip("0") if fraction.rstrip("0") else "")


def label(value):
    if not isinstance(value,str) or not value.strip():
        raise TakeError("Заполни описание. Если реплики нет, dialogue=null.")
    return " ".join(value.split())


def declared_duration(script):
    # Only an explicit duration statement is authoritative. A timestamp on a hook may be an excerpt.
    matches=re.findall(r"(?:длительность|продолжительность|хронометраж)(?: ролика| видео)?[*: \t—–-]+(\d{1,3})(?:[ \t]*(?:сек(?:унд[а-я]*)?|с)\b)",script or "",re.I)
    values={int(v) for v in matches if int(v)>0}
    return values.pop() if len(values)==1 else None


def render_takes(takes, *, existing=None, duration=None, maximum=None):
    if not isinstance(takes,list) or not 1<=len(takes)<=100:
        raise TakeError("Нужно от 1 до 100 дублей.")
    shots=[]
    cursor=Decimal(0)
    used=set()
    unchanged=existing is not None and list(existing)==[t.get("keepId") if isinstance(t,dict) else None for t in takes]
    for index,take in enumerate(takes,1):
        if not isinstance(take,dict):
            raise TakeError(f"Проверь структуру дубля {index}.")
        ident=take.get("keepId",take.get("id"))
        if ident is not None:
            if not isinstance(ident,str) or existing is None or ident not in existing or ident in used:
                raise TakeError(f"Дубль {index} ссылается на неизвестный или повторный id. Для нового дубля укажи id=null.")
            used.add(ident)
        if "keepId" in take:
            if ident is None:
                raise TakeError(f"Дубль {index} без keepId. Для нового дубля заполни все поля.")
            old=existing[ident]
            shot={k:old[k] for k in ("id","scene","timing","text")}
            span=SPAN.fullmatch(shot["timing"])
            # Legacy rows can have an untimed cue or an individual timestamp. Preserve it verbatim.
            if span:
                start=Decimal(span[1])*60+Decimal(span[2].replace(",","."))
                end=Decimal(span[3])*60+Decimal(span[4].replace(",","."))
                if cursor is not None and cursor!=start and not unchanged:
                    raise TakeError(f"Дубль {index} не стыкуется с концом предыдущего.")
                cursor=end
            else:
                cursor=None
            shots.append(shot)
            continue
        start,end=second(take.get("start")),second(take.get("end"))
        actions=take.get("actions")
        if (end<=start or (cursor is not None and start!=cursor) or not isinstance(actions,list) or not 1<=len(actions)<=80):
            raise TakeError(f"Проверь начало, конец и список действий дубля {index}.")
        scene="\n".join(f"{name}: {label(take.get(key))}" for name,key in (
            ("Крупность","framing"),("Ракурс","angle"),("Камера","movement")))
        lines=[]
        edge=start
        for step,action in enumerate(actions,1):
            if not isinstance(action,dict):
                raise TakeError(f"Проверь действие {step} дубля {index}.")
            a,b=second(action.get("start")),second(action.get("end"))
            if a!=edge or not a<b<=end:
                raise TakeError(f"Дубль {index}, действие {step}. Ожидается начало {edge} с и конец не позднее {end} с.")
            description=label(action.get("action"))
            if action.get("dialogue") is not None:
                description+=" — "+label(action["dialogue"])
            lines.append(f"{stamp(a)}–{stamp(b)} — {description}")
            edge=b
        body="\n".join(lines)
        if edge!=end or len(scene)>300 or len(body)>1000:
            raise TakeError(f"Дубль {index}. Действия должны закончиться на {end} с. Проверь длину описаний.")
        shot={"scene":scene,"timing":f"{stamp(start)}–{stamp(end)}","text":body}
        if existing is not None:
            shot["id"]=ident
        shots.append(shot)
        cursor=end
    if maximum is not None and (cursor is None or cursor>second(maximum)):
        raise TakeError("Проверь максимальную длительность ролика.")
    if duration is not None and cursor!=second(duration):
        raise TakeError(f"Заявлено {duration} с. Согласуй последнюю отметку с текстом сценария.")
    return shots
