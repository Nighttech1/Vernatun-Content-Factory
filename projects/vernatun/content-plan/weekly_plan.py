"""Weekly editorial request over the same workspace interface as /plan. Python 3.10+."""
import argparse, datetime as dt, hashlib, http.cookiejar, json, re, urllib.error, urllib.request, uuid
from pathlib import Path

SITE = "https://content.vernatunspeakclub.com"
API = SITE + "/api/growth-workspace"
KEY = "vernatun-weekly-plan"
DEPTS = dict(REL="Рилсы", CAR="Карусели", ART="Статьи", YTB="YouTube", TGP="Telegram и анонсы",
             IMG="Изображения", SCT="Разведка", ANA="Аналитика", EDT="Редактура")
PENDING = "Ждём ответ"
REVIEW = "\n\nПоступило уточнение. Директору проверить изменения перед следующей сводкой."
CLOSED = re.compile(r"\n\nСверка завершена · 9 из 9 · расписание №([0-9]+) · [0-9a-f]{12}\Z")
def check(ok, message):
    if not ok:
        raise SystemExit(message)
def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True,ensure_ascii=False).encode()).hexdigest()
def api(path="", data=None, csrf=None):
    headers={"Origin":SITE, "Referer":SITE+"/plan", "Cache-Control":"no-cache"}
    if csrf: headers["X-Growth-CSRF"]=csrf
    if data is not None: headers["Content-Type"]="application/json"
    req=urllib.request.Request(API+path, None if data is None else json.dumps(data).encode(), headers)
    try:
        with web.open(req,timeout=40) as res: return json.load(res)
    except urllib.error.HTTPError as ex:
        if ex.code==409: raise
        raise SystemExit(f"HTTP {ex.code}. Проверьте доступ и данные. Повторно прочитайте карточку.")
web=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
def card(view):
    c=next((x for x in view["cards"] if x["id"]==KEY),None)
    check(c and KEY in view["activeCardIds"] and not c.get("publication") and not c.get("plannedDate")
          and not c.get("studioDraft",{}).get("slotDate"), "Отсутствует служебная карточка или ей назначен выпуск.")
    return c
def extract(c):
    parts=(c["script"] or "").splitlines()
    rows=c["shots"]
    check(len(rows)==len(DEPTS) and all(x["visual"]==f"{k} · {v}" for x,(k,v) in zip(rows,DEPTS.items())),"Изменилась структура ответов. Проверьте карточку.")
    answers={key:x["spoken"].strip() for key,x in zip(DEPTS,rows)}
    check(parts and parts[0],"Нет активного запроса.")
    return dict(cycle=parts[0],request=c["script"],answers=answers,missing=[k for k,v in answers.items() if not v or v==PENDING],sha256=digest(rows))
def opening(c,cycle,start,end,archive):
    check(start<=end and dt.date.fromisoformat(start).strftime('%G-W%V')==cycle,"Проверьте период.")
    dt.date.fromisoformat(end)
    if c["script"] or c["shots"]:
        current=extract(c)
        if current["cycle"]==cycle:
            check(start+" — "+end in current["request"],"Сверьте границы уже открытого периода.")
            return {}
        check(cycle>current["cycle"] and archive and json.loads(Path(archive).read_text())==current,"Сохраните актуальный ответ предыдущей недели и укажите --previous.")
    body=(cycle+"\nСбор планов отделов · "+start+" — "+end+" · Москва\n"
          "Контент-директор просит сверить свои материалы с календарём и реальными выходами. Укажите ID или новую тему, дату и время МСК, статус, изменения и что нужно до выпуска. Для поддержки укажите связанные ID и замечания. Если изменений нет, подтвердите это явно.\n"
          "Ответ в «Контент-план» → «Канбан разработки» → «Сбор планов отделов» → «Редактировать» → свой шаг → «Речь». Сохраните и перечитайте. Не меняйте чужие строки.\n"
          "Это внутренняя сверка. Не указывайте дату выпуска у этой карточки. Она не запускает производство и не разрешает публикацию.")
    return dict(script=body,shots=[dict(order=i,visual=f"{k} · {v}",spoken=PENDING,onScreen="") for i,(k,v) in enumerate(DEPTS.items())])
def submit(c,cycle,dept,value):
    state=extract(c)
    check(state['cycle']==cycle,"Запрос устарел.")
    check(0<len(value.strip())<=4000 and value.strip()!=PENDING,"Проверьте длину ответа.")
    if state['answers'][dept]==value.strip():return {}
    rows=[dict(x) for x in c['shots']]
    rows[list(DEPTS).index(dept)]['spoken']=value.strip()
    patch=dict(shots=rows)
    if "Сверка завершена" in c['script']:
        marker=CLOSED.search(c["script"])
        check(marker,"Сверьте нестандартную отметку о закрытии вручную.")
        patch["script"]=c["script"][:marker.start()]+REVIEW
    return patch
def close(c,view,cycle,sha,sequence):
    e=view["editorial"]
    state=extract(c)
    check(state['cycle']==cycle and not state['missing'] and sha==state['sha256'],"Сверьте редакцию, все ответы и их контрольную сумму.")
    proof=e["plan"].get("department_check",{})
    check(proof.get("cycle")==cycle and proof.get("responses_sha256")==sha, "Ответы не соответствуют расписанию.")
    check(e["status"]=="synced" and not e["conflicts"] and e["plan"]["sequence"]==sequence,"Дождитесь синхронизации расписания.")
    message=f"Сверка завершена · 9 из 9 · расписание №{sequence} · {sha[:12]}"
    # Manual changes in /plan update shots but leave the previous closing stamp intact.
    body=c["script"].removesuffix(REVIEW)
    marker=CLOSED.search(body)
    if marker:
        if marker.group(0)=="\n\n"+message:return {}
        check(int(marker.group(1))<sequence,"Нужна новая версия расписания после уточнения.")
        body=body[:marker.start()]
    check("Сверка завершена" not in body,"Сверьте нестандартную отметку о закрытии вручную.")
    return dict(script=body+"\n\n"+message)
def main():
    p=argparse.ArgumentParser()
    sub=p.add_subparsers(dest="cmd",required=True)
    sub.add_parser("read")
    for cmd in ("open","reply","close"):
        q=sub.add_parser(cmd)
        q.add_argument("cycle")
        if cmd=="open":
            q.add_argument("start");q.add_argument("end");q.add_argument("--previous")
        if cmd=="reply":
            q.add_argument("dept",choices=list(DEPTS));q.add_argument("response")
        if cmd=="close":
            q.add_argument("sha");q.add_argument("sequence",type=int)
    args=p.parse_args()
    v=api()
    if args.cmd=="read":
        print(json.dumps(extract(card(v)),ensure_ascii=False,indent=2))
        return
    check(v['capabilities'].get('publicDevelopment'),"Для записи используйте штатный вход в /plan.")
    token=api('/session',dict(publicDevelopment=True))['csrfToken']
    original=None
    for _ in range(6):
        c=card(v)
        if args.cmd=="open":patch=opening(c,args.cycle,args.start,args.end,args.previous)
        elif args.cmd=="reply":
            before=extract(c)['answers'][args.dept]
            if original is None:original=before
            check(original==before or before==args.response.strip(),"Конкурирующая правка этого отдела.")
            patch=submit(c,args.cycle,args.dept,args.response)
        else:patch=close(c,v,args.cycle,args.sha,args.sequence)
        if not patch:break
        try:
            api(data=dict(type="update_card",requestId=str(uuid.uuid4()),expectedRevision=v['revision'],cardId=KEY,patch=patch),csrf=token)
            break
        except urllib.error.HTTPError as e:
            if e.code!=409:raise
            v=api()
    else:raise SystemExit("Карточка занята. Перечитайте её перед повтором.")
    latest=api()
    current=extract(card(latest))
    check(current['cycle']==args.cycle,"Период изменился.")
    if args.cmd=="reply": check(current["answers"][args.dept]==args.response.strip(),"Ответ изменился.")
    if args.cmd=="close": check(not close(card(latest), latest, args.cycle, args.sha, args.sequence),"Проверьте итог.")
    print(current['cycle'],args.cmd,"Ожидаются",current["missing"],current["sha256"])
if __name__=="__main__":
    main()
