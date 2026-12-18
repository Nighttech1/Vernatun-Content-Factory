"""Match short Russian lines in public clips. Keep downloaded files in the job sandbox."""
import re
import tempfile
from pathlib import Path
from runtime import Failure, atomic_json, checked_run, sha256
from production import download_references, inspect_video, sandbox, transcribe, disk_check
from scene_search import scene_note

LINK = re.compile(r'https://(?:www\.youtube\.com/watch\?v=[\w-]{11}|youtu\.be/[\w-]{11}|rutube\.ru/video/[a-f0-9]{32}/?)(?![\w/-])',re.ASCII)


def words(s):
    return re.findall('[а-я]+',s.lower().replace('ё','е'))


def request(text):
    if not (re.search(r'\b(?:найди|отыщи|подбери|вставь|добавь)\b',text,re.I)
            and re.search(r'\b(?:на русском|русск\w* (?:озвучк|дубляж)|по-русски)',text,re.I)
            and re.search(r'\b(?:фильм|сцен|отрыв|фрагмент|вставк)',text,re.I)
            and not re.search(r'\b(?:если|не (?:найди|ищи|добавляй|вставляй))\b',text,re.I)):
        return []
    text=text.replace("“","«").replace("”","»")
    quotes = re.findall(r'(?:«|")([а-яёА-ЯЁ ,.!?—–-]{4,84})(?:»|")',text)
    # Use only quoted public dialogue after an explicit cue when a movie is also named.
    anchor = re.search(r'\b(?:реплик\w*|фраз\w*)\s*[:—-]?\s*[«"]',text,re.I)
    if anchor:
        quotes = re.findall(r'(?:«|")([а-яёА-ЯЁ ,.!?—–-]{4,84})(?:»|")',text[anchor.end()-1:])
    return quotes if 1<=len(quotes)<=2 and all(len(words(q))>=2 for q in quotes) else []


def windows(segments, quotes, duration):
    pos, spans = 0, []
    for q in quotes:
        line = words(q)
        for i in range(pos,len(segments)):
            for j in range(i,min(i+3,len(segments))):
                group = segments[i:j+1]
                if words(' '.join(s['text'] for s in group)) != line:
                    continue
                start,end = group[0]['start'],group[-1]['end']
                if not 0 <= start < end <= duration or end-start > 4.8:
                    return []
                spans.append((max(0,start-.08), min(end+.10,duration)))
                pos = j+1
                break
            else:
                continue
            break
        else:
            return []
    if len(spans)==2:
        if spans[1][0]-spans[0][1]>15:
            return []
        spans[0]=(spans[0][0],min(spans[0][1],spans[1][0]))
    return spans if sum(b-a for a,b in spans)<=5 else []


def check_range(message):
    m=re.search(r"для сверки с (\d{1,3}) по (\d{1,3})",message,re.I)
    if not m or not LINK.search(message):
        return None
    a,b=map(int,m.groups())
    return (a,b) if 0<=a<b<=180 and b-a<=30 else None


def extract(work, source, spans, guard, *, preview=False):
    filters, parts = [], []
    for i,(a,b) in enumerate(spans):
        filters.extend([f'[0:v:0]trim=start={a}:end={b},setpts=PTS-STARTPTS,fps=30[v{i}]',
                        f'[0:a:0]atrim=start={a}:end={b},asetpts=PTS-STARTPTS,aresample=48000[a{i}]'])
        parts.append(f'[v{i}][a{i}]')
    filters.append(''.join(parts)+f'concat=n={len(spans)}:v=1:a=1[v][a]')
    target = work/'output'/'insert.mp4'
    length=sum(b-a for a,b in spans)
    rate=str(min(6000,int(36000/(length+1))-192))+'k' if preview else '6000k'
    buffer=rate if preview else '3000k'
    checked_run([*sandbox(work),'/usr/bin/ffmpeg','-v','error','-nostdin','-protocol_whitelist','file',
        '-format_whitelist','mov,matroska','-threads','1','-i',str(source),'-filter_complex_threads','1',
        '-filter_complex',';'.join(filters),'-map','[v]','-map','[a]','-map_metadata','-1','-threads','1',
        '-c:v','libx264','-preset','veryfast','-crf','15','-maxrate',rate,'-bufsize',buffer,'-pix_fmt','yuv420p',
        '-c:a','aac','-b:a','192k','-movflags','+faststart','-y',str(target)],work,guard,timeout=120)
    mime,meta=inspect_video(work,target,guard)
    if not (mime=='video/mp4' and meta.get('hasAudio') and 0<meta.get('duration',0)<=(30.1 if preview else 5.1)
            and 0<target.stat().st_size<=5*1024**2):
        raise Failure('invalid_result')
    return target,meta


def find(job, work, guard, message, quotes):
    links=list(dict.fromkeys(LINK.findall(message)))
    fallback=''
    if not links:
        fallback=scene_note(quotes[0].strip(' ,.!?'),message,guard)
        links=LINK.findall(fallback)
    reasons=[]
    for url in links[:2]:
        guard()
        diagnostics=[]
        stage='видео недоступно'
        try:
            with tempfile.TemporaryDirectory(dir=work.parent) as folder:
                sub=Path(folder)
                disk_check(sub,150*1024**2)
                (sub/'inputs').mkdir()
                (sub/'output').mkdir()
                refs,_=download_references({**job,'context':{'links':[{'url':url}]}},sub,guard,diagnostics=diagnostics)
                src=sub/'inputs'/refs[0]['id']
                stage='не удалось проверить дорожку'
                if url.startswith("https://rutube.ru/"):
                    # Native HLS may arrive in an MPEG-TS container.
                    remux=sub/'output'/'source.mp4'
                    checked_run([*sandbox(sub),'/usr/bin/ffmpeg','-nostdin','-v','error',
                        '-protocol_whitelist','file','-format_whitelist','mov,mpegts,matroska',
                        '-i',str(src),'-map','0:v:0','-map','0:a:0','-map_metadata','-1',
                        '-t','180','-c','copy','-fs','67108864',str(remux)],sub,guard,timeout=60)
                    remux.replace(src)
                    refs[0]['sha256']=sha256(src)
                _,meta=inspect_video(sub,src,guard)
                if not meta['hasAudio'] or meta['duration']>180:
                    reasons.append('нет звука или длиннее трёх минут')
                    continue
                interval=check_range(message) if job.get('type')=='reel_edit_chat' else None
                if interval and interval[1]<=meta['duration']:
                    stage='ошибка выделения участка'
                    target,metadata=extract(sub,src,[interval],guard,preview=True)
                    dest=work/'output'/'insert.mp4'
                    target.replace(dest)
                    title='Сверка '+sha256(dest)[:8]
                    return {'provider':'Студия','title':title,'license':'Только сверка '+url+'. Права на выпуск не подтверждены.',
                        'bytes':dest.stat().st_size,'sha256':sha256(dest),'metadata':metadata}, (
                        f'Сохранила в исходники {title}.mp4 с {interval[0]} по {interval[1]} секунду для ручной сверки. '
                        f'Язык и реплики пока не проверены. [Источник]({url})')
                asset={**refs[0],'role':'video','metadata':meta}
                atomic_json(sub/'assets.json',[asset])
                docs=transcribe(sub,guard,[asset],require_speech=False)
                spans=windows(docs[0]['segments'],quotes,meta['duration']) if docs else []
                if not spans:
                    reasons.append('не удалось точно выделить реплики до 5 секунд')
                    continue
                stage='ошибка нарезки'
                target,metadata=extract(sub,src,spans,guard)
                dest=work/'output'/'insert.mp4'
                target.replace(dest)
                title='Диалог RU '+sha256(dest)[:8]
                return {'provider':'Студия','title':title,'license':'Черновая нарезка из '+url+'. Права на выпуск не подтверждены.',
                    'bytes':dest.stat().st_size,'sha256':sha256(dest),'metadata':metadata}, (
                    f'В «Исходники» добавлен {title}.mp4. Русские реплики сверены по речи, между ними сделана прямая склейка. '
                    f'Проверь звук и кадр перед выпуском. [Источник]({url})')
        except Failure as e:
            if e.code not in {'engine_unavailable','waiting_material','invalid_result','drive_source_invalid','timeout'}:
                raise
            causes={"no_tool":"загрузчик не установлен","isolated_process":"не запустилась изолированная загрузка",
                    "time_limit":"истекло время ожидания","origin_denied":"источник отклонил запрос",
                    "login_required":"источник требует входа","path_length":"ошибка пути",
                    "format_unavailable":"нет подходящей дорожки","size_limit":"превышен размер"}
            reasons.append(causes.get(diagnostics[0],stage) if diagnostics else stage)
        except (ValueError, KeyError, IndexError, TypeError, OSError):
            reasons.append(stage)
    guard()
    fallback=fallback or 'Укажи реплики в кавычках или ссылку на короткую сцену.'
    return None, ('Вставка не добавлена. '+'. '.join(f'Клип {i+1} — {r}' for i,r in enumerate(reasons))+
                  '. Можно добавить файл с русским звуком в «Исходники».' if reasons else fallback)
