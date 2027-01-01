import type { RegistrationMonth } from './meeting-registrations'
import type { WorkspaceCard } from './workspace-model'
import { registry } from './team-registry'
import type { TeamEvent } from './team-types'

type Post = {date:string|null;code?:string|null;accounts?:string[]|null;status:string;format:string}
export type Inputs = {
  cards: WorkspaceCard[]
  calendar: RegistrationMonth | null
  publications: {asOf:string;posts:Post[]}
}
const formats = [
  ['reel-lead', /-REL-|reel|короткое видео/i, 'Проверить сценарий и раскадровку'],
  ['carousel-lead', /-CAR-|carousel|карусел/i, 'Проверить текст и согласование каруселей'],
  ['youtube-lead', /-YT[B]?-|youtube|ютуб/i, 'Проверить описание и согласование YouTube'],
  ['article-lead', /-ART-|article|статья|статьи/i, 'Проверить готовность статьи'],
] as const
export function executor(c:WorkspaceCard) {
  for (const type of [c.briefPath,c.studioDraft?.moduleId,c.format]) {
    if (type) {
      const match = formats.find(([,pattern])=>pattern.test(type))
      if (match) return match[0]
    }
  }
}
export function moscowDay(date:Date) {
  return new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow'}).format(date)
}
type Finding = {pass:boolean; message:string; detail?:string; proof:string; next:string}
type LogEntry = {event:TeamEvent; detail?:string}

// Synchronous, read-only jobs. Only the validated outcome of each check can
// advance its parent. No calls to private chats, media tools or publishers.
export function work(input:Inputs, now:Date, taskId:string) {
  const log:LogEntry[]=[]
  const today=moscowDay(now)
  const at=now.toISOString()
  const due=new Date(now.getTime()+3600000).toISOString()
  function assign(to:string,title:string,criterion:string) {
    const from=registry.members.find(m=>m.id===to)?.managerId
    if (!from) throw Error('Unknown delegation')
    const manager=from
    function record(status:TeamEvent['status'],result:string,next:string,evidence:string|null=null,detail?:string) {
      log.push({event:{id:taskId+'-'+log.length,taskId,at,due,version:registry.version,
        from:manager,to,title,status,result,criterion,evidence,next},detail})
    }
    record('assigned','Поручение по регламенту команды','Запустить автоматическую проверку')
    record('started','Проверка начата','Сверить результат с критерием')
    return (f:Finding)=>{
      if (f.pass && f.proof) {
        record('submitted',f.message,'Проверить основание',f.proof,f.detail)
        record('accepted',f.message,f.next,'Автопроверка · '+f.proof,f.detail)
        return true
      }
      record('blocked',f.message,f.next,null,f.detail)
      return false
    }
  }

  const research=assign('research-lead','Свести источники и состояние плана','Есть проверенный источник и разбор действующего плана')
  const scout=assign('scout','Сверить основания редакционных карточек','Указаны ссылка, пояснение и дата наблюдения не в будущем')
  const active=input.cards.filter(c=>!c.publication && !c.scheduleSlot?.inactive)
  const date=(c:WorkspaceCard)=>c.plannedDate ?? ''
  const verified=active.filter(c=>c.origin.evidence==='verified' && c.origin.url &&
    c.origin.note.trim() && c.origin.observedAt && c.origin.observedAt<=today)
  const sourced=scout({pass:verified.length>0,message:verified.length?'Найдены подтверждённые источники в плане':'Нет проверенных источников в открытых карточках',
    proof:'Ссылка, пояснение и дата сверены',detail:'Проверено оснований '+verified.length+' из '+active.length,
    next:verified.length?'Передать выборку руководителю аналитики':'Запросить проверку оснований в плане'})
  const analyst=assign('analyst','Выделить просроченные позиции','У открытых карточек проверены срок и факт публикации')
  const overdue=active.filter(c=>date(c) && date(c)<today)
  const dated=active.filter(date)
  const measured=analyst({pass:dated.length>0, message:dated.length?'Составлена выборка по срокам':'Нет открытых карточек с датами',
    detail:'С датой '+dated.length+' из '+active.length+' · просрочено без ссылки '+overdue.length,
    proof:'Срок раньше текущего дня МСК и нет публикации',next:'Передать сводку руководителю аналитики'})
  const ready=sourced && measured && verified.some(date)
  const decision=research({pass:ready,message:ready?'Сопоставлены источники и сроки':'Недостаточно оснований для изменения плана',
    proof:'Найдены карточки со сроком и проверенным источником',next:ready?'Директору клуба на распределение':'Оставить план без изменений, проверить пробелы через час'})

  const meeting=assign('meeting-lead','Сопоставить календарь с явкой за месяц','Прошедшие встречи совпадают с фактом по дате и направлению')
  const cal=input.calendar
  const rows=cal?.rows.filter(r=>r.date<today) ?? []
  const facts=cal?.attendance?.filter(f=>f.date<today) ?? []
  const same=(a:{date:string;direction:string},b:{date:string;direction:string})=>a.date===b.date && a.direction===b.direction
  const missing=rows.filter(r=>r.meetings!==1 || rows.filter(o=>same(r,o)).length!==1 || facts.filter(a=>same(r,a)).length!==1)
  const unmatched=facts.filter(a=>!rows.some(r=>same(r,a)))
  const complete=!!cal && !cal.stale && !cal.attendanceOffline && rows.length>0 && !missing.length && !unmatched.length
  meeting({pass:complete,message:complete?'Явка сверена с календарём':!cal || cal.stale || cal.attendanceOffline?'Нет свежей выгрузки календаря или явки':!rows.length && !unmatched.length?'За месяц пока нет прошедших дат для сверки':'Есть пробелы или неоднозначные встречи',
    detail:cal?'Строк до сегодня '+rows.length+' · без однозначного факта '+missing.length+' · вне календаря '+unmatched.length:undefined,
    proof:'Календарь и реестр явки',next:complete?'Передать сводку директору':'Повторить сверку без подстановки записей вместо явки'})

  const partners=assign('partnerships-lead','Найти совместные публикации за месяц','Оба профиля указаны в одном опубликованном материале с кодом')
  const posts=input.publications.posts.filter(p=>p.date && p.date.startsWith(today.slice(0,7)) && p.date<=today &&
    p.code && p.status==='published' && p.accounts?.includes('mosarmclub.vibe') && p.accounts.includes('mosarmclub'))
  partners({pass:!!posts.length,message:posts.length?'Найдены подтверждения совместных публикаций':'В доступной выборке нет подтверждения сотрудничества',
    proof:'Реестр публикаций на '+input.publications.asOf,detail:'Уникальных кодов '+new Set(posts.map(p=>p.code)).size+' · реестр от '+input.publications.asOf,
    next:'Сверить источник новых гостей отдельно'})

  const content=assign('content-director',decision?'Решение директора · проверить ближайшие материалы':'Решение директора · провести аудит без изменения плана',
    'Проверены сроки, форматы и недостающие материалы в общем плане')
  const covered=new Set<string>()
  const ordered=active.slice().sort((a,b)=>(date(a)||'9999').localeCompare(date(b)||'9999') || a.id.localeCompare(b.id))
  for (const [role,,title] of formats) {
    const check=assign(role,title,'Есть срок, проверенный источник, текст и одобрение отдела. Для Reels нужна раскадровка')
    const group=ordered.filter(c=>executor(c)===role)
    const findings=group.map(c=>{
      covered.add(c.id)
      const gaps=[
        !date(c) && 'назначить срок', !verified.includes(c) && 'подтвердить источник',
        !c.script?.trim() && 'подготовить текст', role==='reel-lead' && !c.shots.length && 'добавить раскадровку',
        c.departmentDecision.status!=='approved' && 'получить решение отдела',
      ].filter(Boolean)
      return {id:c.id,date:date(c),title:c.title,gaps}
    })
    // Prioritise dated, substantiated work when the director's evidence gate passes.
    const pending=findings.filter(f=>f.gaps.length)
    const first=(decision && pending.find(f=>f.date && !f.gaps.includes('подтвердить источник'))) || pending[0] || findings[0]
    const ok=!!first && !first.gaps.length
    check({pass:ok,message:!first?'Нет назначенных материалов в плане':ok?'Проверены редакционные поля карточек':'Составлен список недостающих материалов',
      detail:first?'В очереди '+group.length+' · '+first.id+' · '+first.title.slice(0,120)+' · '+(first.date||'без даты')+' · '+(first.gaps.join(', ')||'комплектно'):undefined,
      proof:'Срок, источник, материал и решение отдела в /plan',next:ok?'Передать на редакционную проверку без публикации':first?'Устранить пропуски в /plan':'Повторить при появлении задач'})
  }
  const service=assign('telegram-bot','Проверить свежесть выгрузки записей','Календарь получен в пределах срока обновления')
  service({pass:!!cal && !cal.stale,message:cal && !cal.stale?'Снимок записей актуален':'Нет свежего снимка записей',
    proof:'Дата формирования календаря',detail:cal?.generatedAt,next:'Статус отправки и статистика канала требуют отдельных подтверждений'})
  const mapped=covered.size>0 && covered.size===active.length
  content({pass:mapped,message:mapped?'Аудит распределён по форматам':'Для части форматов нет подтверждённого назначения',
    detail:'Распределено '+covered.size+' из '+active.length,proof:'Каждая открытая карточка учтена один раз',
    next:'Сверить замечания отделов в /plan. Разрешение на выпуск не выдавалось'})
  return log
}
