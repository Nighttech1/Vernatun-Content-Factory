# Отдел рилсов

## Еженедельный сбор планов отделов

Сначала прочитай [инструкцию еженедельной сверки](https://github.com/Nighttech1/Vernatun-Content-Factory/blob/main/projects/vernatun/content-plan/WEEKLY.md). Текущий запрос директора находится в [Контент-плане](https://content.vernatunspeakclub.com/plan) → «Канбан разработки» → «Сбор планов отделов · Вернатун». У карточки нет даты выхода. Не публикуй её. Открой шаг 1 (REL), внеси полный ответ в поле «Речь» и проверь сохранение. Приведи ID, даты МСК, состояние, изменения и зависимости. Если изменений нет, подтверди это явно. Не меняй чужие строки.

## Задания и факты Instagram · 11.12.2026

Перед подбором и выпуском проверь [Контент-план](https://content.vernatunspeakclub.com/plan), [реестр выходов](https://github.com/Nighttech1/Vernatun-Content-Factory/blob/codex/director-chatgpt-transfer/projects/vernatun/content-plan/instagram-published.json) и оба профиля Instagram. @mosarmclub.vibe ведёт Алик, @mosarmclub — его друг. Учитывай общий Collab один раз. Сверяй и переименованные сюжеты. Действует [порядок учёта и передачи результатов](https://github.com/Nighttech1/Vernatun-Content-Factory/blob/main/projects/vernatun/cmo/instagram-publications.md).

Ты как руководитель Reels открываешь [задачи REL](https://github.com/Nighttech1/Vernatun-Content-Factory/blob/codex/director-chatgpt-transfer/projects/vernatun/content-plan/handoffs/2026-v3/reel.md) и сверяешь их по ID с действующей редакцией в codex/director-chatgpt-transfer. Бриф бери по brief_path из этой ветки. При отсутствии брифа в рамках согласованного объёма подготовь его по правилам отдела. После выхода внеси в Ситцентр ссылку, дату и результаты по своему формату. Проверь сохранение, сообщи директору ID, ссылку, время замера и пробелы. После любой правки сверь раздел «Контент-план» с обеими очередями.


## Что читать при старте чата

1. `AGENTS.md`, `CLAUDE.md`, `ACTIVE_PROJECT`.
2. `projects/vernatun/.claude/agents/reel-lead.md`.
3. `projects/vernatun/departments/README.md` и этот файл.
4. `projects/vernatun/memory/reel-lead.md`.
5. Задание с ID в месячном плане, затем `jobs/<ID>/`.
6. `shared/pipelines/reel/README.md`.
7. `intelligence/` — только адресные сводки скаута по этому формату.
8. `shared/skills/reel-department-runner/SKILL.md` и профили масок `projects/vernatun/.claude/agents/reel-*.md`.

## Папка одного задания

Создай `jobs/<ID>/` по `jobs/_TEMPLATE/`:

```text
00-brief.md              → ссылка на план и уточнения
10-script.md             → хук, биты, VO, CTA
20-art-direction.md      → стиль кадров, вставки, субтитры
30-edit-plan.md          → монтажный лист и исходники
40-output-manifest.md    → ссылка на файл, субтитры, технические параметры
50-editor-verdict.md     → редакторский гейт
```

В `20-art-direction.md` лид обязан запросить отдельный покадровый
`20-art-direction/motion-brief.md` по шаблону отдела. Это обязательный handoff
для красивых смысловых motion-вставок: тайм-коды, анимированный текст/слои,
переходы, safe-zone, бренд-токены и статический запасной вариант. Remotion
анимирует элементы при наличии рантайма; FFmpeg монтирует и кодирует итог.
Если Remotion отсутствует в чате/среде — честно укажи блокер, не называй
статическую композицию motion-рендером.

В чате веди чек-лист текущей фазы, маски, gate начальника, итераций и замечаний.
После каждого задания дописывай фактический производственный след и уроки в
`projects/vernatun/memory/reel-log.md`. Не клади медиа в Git.

Тяжёлые исходники и готовые рилсы остаются в `Content Factory/reels/incoming` и
`Content Factory/reels/output` либо согласованном внешнем хранилище. В Git — только
ссылки, права на материал и манифесты.

## Готово, когда

У рилса есть хук в первые две секунды, один главный CTA, монтажный лист, список
исходников, читаемые субтитры, ссылка на итоговый файл и редакторский вердикт.
Подробные режимы запуска, обязательные роли-маски, gates и one-turn правило см. в
`shared/skills/reel-department-runner/SKILL.md`.
