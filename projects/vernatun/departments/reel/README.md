# Отдел рилсов

Для Reels «Вернатуна» с идеи до проверки после выхода применяй [регламент проверки рисков](SAFETY.md) на каждом этапе, включая срочные изменения. Фиксируй результат по версии. Открытый риск требует правки или остановки выпуска до повторной проверки. Не обещай защиты от жалоб.

## Памятка перед публикацией Reels · 12.12.2026

При каждой выдаче готового рилса «Вернатуна» и при подготовке выпуска давай Алику в чате [пошаговый чек-лист](INSTAGRAM-LAUNCH.md) до, во время и после публикации. Адаптируй его к ролику, телефону и доступности Trial. Не публикуй без согласования.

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

## Разбор чужого рилса и повторное использование оформления

Для анализа видео/ссылки и сохранения «Дизайн N» используй
`shared/skills/reel-reference-analysis/SKILL.md`. Индекс и карточки —
`designs/`. Разбор отделён от производства; исходный ролик не становится
разрешённым материалом нашего монтажа автоматически. В брифе нового рилса можно
указать номер и версию дизайна; параметры переносятся в арт-дирекшен и motion-brief.

## Стандарт монтажа и уровни сложности

Для монтажа комедийных Reels читать `shared/skills/vernatun-reel-editing-craft/SKILL.md` после бренд-правил. Его категории `SIMPLE` (базовый режим), `POLISHED` (акцентная типографика), `SHOWCASE` (маски/графические переходы) — не отдельные пайплайны, а ограничения художественной сложности. Пользовательский референс 19.11.2026 сохранён как `designs/DESIGN-001.md`: переносить общую механику без копирования чужой графики/аудио. FFmpeg — baseline, Remotion только когда действительно нужен motion и среда поддерживает рендер, word-level transcription/автовырезание пауз — только с ручным контролем комедийного ритма. Одна таблица сценария и Gemini/Veo prompt после согласования по действующему правилу.

## Финальный арт-директор до редактора (обязательно с 21.11.2026)
После финального MP4 и **перед** `editor` включать `reel-art-director-final` по `shared/skills/reel-final-art-direction/SKILL.md`; запись в `jobs/<ID>/45-final-art-director-verdict.md`. Смотреть весь реально проигрываемый видеоролик со звуком, а не только кадры. При `REWORK` заводить дефект с таймкодом и возвращать строго ответственному специалисту; после исправления снова проверять. Без art-director `ACCEPT` и editor `ACCEPT` финальный выпуск пользователю не сдаётся. Новые методики по монтажу/хукам/HyperFrames/Remotion: `shared/skills/reel-motion-research-playbook/SKILL.md`. Подключение стороннего CLI и установка в рантайме **не подтверждаются наличием ссылок**.

## Папка одного задания

Создай `jobs/<ID>/` по `jobs/_TEMPLATE/`:

```text
00-brief.md              → ссылка на план и уточнения
10-script.md             → хук, биты, VO, CTA
20-art-direction.md      → стиль кадров, вставки, субтитры
30-edit-plan.md          → монтажный лист и исходники
40-output-manifest.md    → ссылка на файл, субтитры, технические параметры
45-final-art-director-verdict.md → художественный gate после MP4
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

## Продолжение в обычном ChatGPT

- Вход: START-CHATGPT.md; состояние: CHATGPT-HANDOFF.md (в этой папке).
- Реестр профилей оформления: designs/README.md; шаблон: designs/_TEMPLATE.md.
- Апскейл/качество: shared/skills/reel-quality-enhancement/SKILL.md.
- Перед работой проверять инструменты нового чата; Git не переносит runtime/OAuth.

## Отдельный pipeline: улучшение качества

Для существующего видео: `shared/pipelines/video-quality/README.md`.
Это отдельная обработка VQ-YYYYMM-NN, без генерации нового рилса и изменения
контент-плана. Связанный REL ID сохраняется отдельно. Статус локальной проверки
и входы: `quality/`. Права, принятая проба и полный просмотр финала обязательны.


## Owner rule 2026-11-17: approval -> Gemini visual reference prompt
1. Start with five short, sourced, straightforward viral comedy options for selection, not heavy VFX. Prefer one actor, maximum two, a smartphone, 5-20 minutes shooting, 0-2 ordinary cuts; universal comedy is fine.
2. After explicit scenario approval, immediately provide the full shooting sheet plus a paste-ready Gemini/Veo prompt for a reference video, with 9:16, model-supported runtime, precise timed scenes, staging, fixed actors/background, camera, edits, audio, and negative instructions. This is a prompt, not an automatically generated MP4.
3. Do not automatically send candidates to the web dashboard or publish. Git content changes go straight to main as permitted; editor review and explicit owner approval are still required before publication. Use shared/skills/reels-competitor-intelligence/SKILL.md for the research methodology.

## Mandatory one-table delivery format (owner decision 2026-11-17)
After the owner approves a Reels idea, ALWAYS send exactly ONE consolidated Markdown shooting/storyboard table containing: timecode; who appears and shot framing / camera placement; actions; exact spoken dialogue and inner voice; overlay texts; cut/edit/sound; acting cues. Avoid separate or duplicated tables for the same reel. This is a presentation rule, not a replacement for files in jobs/<ID>/ or editorial gates. Supply a Gemini/Veo reference-video prompt separately as a copy-ready text block when required by existing instructions. Before approval, use brief pitch format.

## Required mastering / Google Drive delivery (owner decision 2026-11-20)
- Master: **2160x3840 vertical (9:16), constant 60 fps, MP4 H.264 video + AAC audio**. Prefer native 4K/60 source in future shoots. If source is 1080p/30, use high-quality upscaling (and 60 fps conversion when feasible), but report that real detail and real motion information were not recorded natively. Do not report a rescaled file as native.
- Deliver video into the verified Drive folder `output`: https://drive.google.com/drive/folders/1c11_x2x6OgU2x0Vjm0cMhA3MsKf9P0-9 (folder ID: `1c11_x2x6OgU2x0Vjm0cMhA3MsKf9P0-9`). Provide the confirmed Drive file link to the owner; check metadata and the exported MP4 with ffprobe. Prefer Drive link over a sandbox link for user delivery.
- Keep source videos, preview and rendered media off Git; only safe manifests/text in repo. Editorial gate and explicit owner approval remain necessary before public posting.

## Обязательный стандарт титров и чистого кадра · решение владельца 20.11.2026 (уточнение)
- **Точный шрифт хуков и крупных титров Reels: Bebas Neue** (владелец написал «bebas manue»). Не подменять Noto Sans, Anton, Bebas-подобным или стилизацией без ясного предупреждения. Если точный разрешённый файл шрифта отсутствует, ставить gate `FONT_BEBAS_NEUE_MISSING` и не называть финальный файл принятым. Утверждённый заголовочный шрифт каруселей Glanz Regular сохраняется; это исключение только для Reels.
- Для Reels «Она сказала: ненадолго» в **первой фразе** разместить 🇦🇲💃 вместе с текстом, не отдельный правый угол. Второй хук: «ОНА ЖЕ: СПУСТЯ 3 ЧАСА», та же типографическая система.
- Замена музыки: удалить исходную аудиодорожку целиком, выбрать из пользовательского MP3 отрезок **с отметки 04:04 (244 секунды)** и наложить ОДНОЙ непрерывной дорожкой поверх всех склеек; проверять фазу ритма и отсутствие скачков громкости.
- **Никаких непрозрачных полос поверх действия.** Удалять исходные вшитые субтитры из исходника без титров либо аккуратной локальной маской/видеовосстановлением. После удаления при реальном движении людей проверять качество по нескольким кадрам каждого фрагмента. Видимые следы, смазывания и повторные призрачные буквы = EDITOR REJECT; если качественное удаление без clean-source невозможно, запрашивать чистый исходник, а не объявлять ролик готовым.
- Не вставлять горизонтальный дубль и кадры с чёрными полями, если владелец их исключил; сохранять безопасные зоны, лица и целостный хук.
- До ссылки на итоговый Google Drive-файл QA обязан проверить **точность шрифта, звук одним куском, отсутствие старых субтитров и плашек, читаемость текста, отсутствие горизонтального кадра, 4K/60 экспорт (с честной пометкой upscale)**. Ошибка любого пункта — исправить и повторить проверку.

## Утверждённая двухшрифтовая система Reels (21.11.2026)
**Новое решение владельца заменяет обязательность Bebas Neue для Reels.** В этой системе primary = **Measure by Iomaio / Measure Regular** (архив владельца `measure_by_iomaio.rar`, файлы `Measure.ttf`, `Measure.otf`); используем **только для главного цветного слова или группы слов**: например «5 МИНУТ», «3 ЧАСА». Secondary = **AA Logotyper Regular** (архив владельца `aa logotyper.zip`, файл `AA Logotyper.otf`); используем для остального обычного белого текста в том же заголовке/субтитре. Не подменять шрифты похожими без явно обозначенного блокера и согласования.
- Контрастный цвет акцента (в этом Reels — фиолетовый) применяется к primary Measure. В одном хуке максимум один смысловой цветной акцент; остальные слова AA Logotyper. Цвет/толщина/расположение должны быть согласованы с brand brief и просмотрены на экране телефона.
- Эмодзи 🇦🇲💃 должны находиться **в составе первой строки текста**, естественно вписаны в одну строку, не отдельной угловой плашкой; emoji font может быть отдельным техническим fallback без нарушения текстовой строки.
- Рендер-тайм должен получить реальные файлы из предоставленных владельцем архивов, валидировать внутренние имена `Measure` / `AA Logotyper` и кириллицу, затем проверить фактический готовый MP4. Отсутствие primary или secondary → `FONT_PRIMARY_MISSING` / `FONT_SECONDARY_MISSING` и арт-гейт REWORK.
- Архив AA Logotyper содержит лицензию «Free for Personal and Commercial Use». В архиве Measure лицензионного файла нет: **не публиковать бинарники Measure в Git и не распространять** до отдельной проверки права на перераспространение. Сами пользовательские файлы можно использовать в порученном монтаже; Git хранит названия, хеши/инструкции, не binaries.
- Для каруселей сохраняется отдельный существующий стандарт Glanz Regular; правило относится к Reels.

## MV Weekend trial + complete entrance rule (owner decision 2026-11-21)
- For the current 'Ta samaya podruga' Reel, **trial MV-WEEKEND** as colored primary, supplied in user's mv-weekend.zip (MV-WEEKEND.otf). Secondary ordinary white text remains AA Logotyper Regular. Do not silently change the global Measure default before the owner approves this typography trial.
- Check actual font family metadata and visual Cyrillic output. License in MV Weekend zip says Freeware; this does not establish redistribution permission. Do not add raw font binaries to public Git without license review.
- Entry hook must show the girl from her first meaningful appearance **until she completely leaves the shot**, not cut her off mid-motion. Allocate about 3+ seconds of on-screen time for full readable two-line hook; avoid a long initially empty door or lingering empty door after she passes.
- At the first frame of the dance cut, change text immediately to 'ОНА ЖЕ: СПУСТЯ 3 ЧАСА' and retain it until the last frame. Keep music bed continuous, sourced at 04:04 of owner's MP3. Validate cut and title alignment frame-by-frame and mobile readability at real playback speed.

## Reels pacing default (owner feedback 21.11.2026)
- For this short dance-comedy format, after the hook **prefer evenly timed dance shots** (target ~3 seconds per shot) unless an individual scene's action demands another duration. Avoid allowing one long middle shot to crowd out the following two. Explicitly review shot lengths in an edit decision list and cut-by-cut contact frames.
- Where source camera movement or choreography is inconsistent, adjust segment speed for comparable perceived on-screen energy; do not blindly impose identical speed ratios at the expense of awkward freezes or shots showing only feet. In the accepted review candidate v11: hook 3.35s; three post-hook shots ~3.0s each, roughly x6 / x6 / x4 raw speed (variation chosen to preserve the five dancers and avoid floor-only footage).
- Respect the selected yellow MV Weekend accent + AA Logotyper ordinary text for this current trial, seamless provided music and immediate dance headline at the cut. Verify on a playable exported MP4 and keep 4K/60 derived-from-30fps labeled as non-native.


## QUALITY-PRESERVATION GATE — решение владельца 22.11.2026

**Обязательное правило: сохранять максимальное реальное качество исходных видео на каждом этапе.** Это правило уточняет и при конфликте имеет приоритет над старым безусловным экспортом 4K/60: апскейл и дублирование кадров не добавляют натуральную детализацию или плавность.

1. INGEST / reel-footage-editor: принимать оригинальные MOV/MP4 прямо с телефона в папку Google Drive Content Factory/reels/incoming или через Telegram исключительно **как файл/документ без сжатия**, не как обычное видео. Quick Share, AirDrop, кабель, Bluetooth допустимы, если файл передаётся байт-в-байт. Превью из мессенджеров, стриминг Drive и скачанное из соцсетей не считать camera originals.
2. SOURCE MANIFEST: по каждому файлу при наличии измерить и сохранить имя, размер в байтах, SHA-256, разрешение, fps, длительность, video/audio codecs, bitrate, rotation и характеристики цвета HDR/SDR. Хранить неизменённый оригинал. Если контрольная сумма у отправителя доступна, сравнить её с принятой; несовпадение требует повторной передачи. Нет исходного SHA — отметить UNKNOWN, а не «сжатия точно нет».
3. EDIT / reel-rough-cutter, reel-motion-designer: работать с оригиналами или прокси только для предпросмотра; перед финальным рендером заменить прокси на full-quality originals. Избегать многократных промежуточных lossy export. Сохранять непрерывную музыкальную дорожку. Скорость ×3/×6 из исходных 30 fps проверять на реальном движении: вывод 60 fps не устраняет рывки автоматически.
4. EXPORT / reel-finisher: формировать архивный мастер с параметрами, оправданными исходником, и **отдельную публикационную Instagram-версию** при необходимости. Для нативного 1080p/30 исходника разумный начальный пресет Instagram delivery — 1080×1920, H.264/AAC, 30fps и ~8–12 Mbps с визуальной проверкой; это ориентир, не требование платформы. Требуемый владельцем 2160×3840/60 мастер допустим, но когда источники слабее — явно ставить UPSCALED_NON_NATIVE / FPS_CONVERTED_NON_NATIVE, не заявлять о приросте реальной детализации. Не повышать размер/fps только ради числа в названии файла.
5. QUALITY CONTROL / reel-finisher + reel-art-director-final: проверить ffprobe, полное декодирование и полный просмотр со звуком локального готового MP4; сравнить с исходниками при одинаковом масштабе сцены (лица, шум, артефакты, резкость, цвет, движение и звук). Отдельно проверить титры, safe areas, непрерывность музыки, отсутствие чёрных полос. При видимом ухудшении — EXPORT_QA_FAIL, адресный REWORK нужной роли, повтор рендера и QA.
6. DELIVERY: финалы загружать как оригинальные файлы в Google Drive Content Factory/reels/output; при кнопке «Скачать» Drive не перекодирует исходные байты, хотя потоковый плеер Drive может показывать сниженное качество. Где возможно, сравнивать SHA-256 до загрузки и после скачивания: совпадение удостоверяет байтовую идентичность, а не качество кодирования. Публикующий скачивает оригинал, не пересылает обычным Telegram-видео, не делает screen recording или повторный экспорт, при наличии включает «загружать в наивысшем качестве» и проверяет опубликованный ролик после обработки Instagram. Instagram всё равно может пережимать.
7. GATES: подозрение на пережатые исходники — LOSSY_INPUT или SOURCE_QUALITY_UNVERIFIED; источник хуже камеры, отсутствие сравнения или дефекты финала не считать автоматическим ACCEPT. Reel-lead проверяет каждый этап, финальный арт-директор сравнивает мастер с исходником, редактор сохраняет отдельную приёмку. Медиа не коммитить в Git; хранить только безопасные манифесты, параметры и ссылки. Внешняя публикация только после апрува владельца.

С 29 ноября 2026 действует утверждённая трёхшрифтовая система по `projects/vernatun/brand/design.md`. Все предыдущие требования Bebas Neue, Measure и Glanz-only являются историческими для соответствующих версий.

## Meme Hunter и ближайшая съёмка (29.11.2026)
- Новый специалист reel-meme-hunter (профиль projects/vernatun/.claude/agents/reel-meme-hunter.md), навык shared/skills/reel-meme-hunting/SKILL.md. Работает после исследователя, до сценариста. Обязателен для мем-разведки, видео-реакций и аудио из кино/сериалов/мультфильмов. Может подбирать звук первым, затем оригинальный смешной текстовый хук. Для иных заданий допустим SKIP с причиной.
- Передаёт конкретные ссылки, таймкоды, контекст, фактический статус просмотра/прослушивания и прав, идеи и оценку простоты. Сценарист выбирает оригинальную адаптацию, footage-editor/editor проверяют права, арт-директор проверяет фактическое совпадение текста и аудио. Никакого скачивания чужих материалов или публикации без разрешённого пути.
- Очередь съёмки ведётся в действующем месячном плане (NEXT_SHOOT), а не в отдельном календаре. Первый приоритет — V-202611-REL-72 «Армянские корни Насти», съёмка ещё не состоялась. Не переносить автоматически в ситцентр, не придумывать дату или факт публикации.

## Утверждённая типографика 29.11.2026
Primary цветной акцент — MV Weekend; secondary обычный текст, мемы, субтитры — AA Logotyper; tertiary эстетические и культурные вставки — Glanz. Для армянских букв Noto Sans Armenian как технический fallback. Не использовать все три шрифта одновременно в одном хуке без необходимости. Проверять фактические файлы и глифы; отсутствие — REWORK, а не молчаливая подмена. Общий стандарт распространяется на весь контент клуба, но изменения в отдельном Telegram-боте выполняются его командой самостоятельно.


## Custom Reels — рабочее пространство владельца (30.11.2026)
Целевой раздел: https://content.vernatunspeakclub.com/studio/custom-reels. Использовать существующую карточку/ID, не создавать параллельную очередь. По поручению владельца получать референсы и аудиомемы, анализировать фактически доступные кадры/звук, проверять права, готовить оригинальную адаптацию. После согласования — единая таблица съёмки и Gemini/Veo prompt; сохранять их в той же карточке через подтверждённый интерфейс. После получения оригиналов — монтаж, проверка речи, арт-директор и editor. Доставлять принятый MP4 в Google Drive output и дублировать доступ к тому же мастеру в карточке (предпросмотр и скачивание оригинала). Не перекодировать скачиваемый мастер; сверять версию, SHA-256, размер, разрешение и FPS. Закрытые медиа не помещать в публичный Git. Автопубликация запрещена.

Статус 30.11.2026: живой URL недоступен из текущего окружения (DNS), код конкретного маршрута не найден по проверенным путям main и codex/director-chatgpt-transfer. API, получение медиа и обратная доставка не подтверждены. Для интеграции сначала выяснить действующий source SHA и контракт существующего раздела; использовать штатную авторизацию и подтверждённый транспорт Git/Drive либо защищённый API/MCP. Не создавать публичный write endpoint. До подтверждения работать с прямыми Drive-ссылками и явно отмечать зеркалирование на сайт как pending. GitHub Actions и фоновые задания не запускать автоматически.


## Обязательная личная приёмка начальницей Reels перед выдачей (08.12.2026)
После реального рендера, reel-art-director-final и editor, но ДО выдачи владельцу как готового ролика, reel-lead лично выполняет отдельный финальный проход по ТОЧНОМУ экспортированному MP4 (не по сценарию, PNG-слою, превью, прошлой версии или только ffprobe). Обязательно для каждого ролика, включая даже одну правку титра/цвета/таймкода. Любое изменение файла аннулирует старые verdict/ACCEPT. Сверить полный актуальный бриф и все последние требования владельца, точный текст/регистр/шрифт и фактический цвет букв после композиции и кодирования (в частности HDR/SDR), эмодзи, размер, safe-zone, видимость титра на всех сценах, отсутствие старых букв, нарезку и движение, сохранность естественных цветов/деталей/нативного FPS, звук, музыку, синхронность, отсутствие лишних эффектов и артефактов. Просмотреть весь файл со звуком; сравнить ключевые кадры с оригиналами, выполнить полный decode и ffprobe; проверить именно доставляемый файл, его SHA-256, совпадение с Drive/студией. При несовпадении с брифом — REWORK с таймкодом и ответственной ролью, исправить, перерендерить, повторить приёмку. До явного LEAD_FINAL_ACCEPT на конкретный hash запрещено обозначать ролик FINAL/готов к публикации/согласован. При невозможности реально просмотреть/прослушать — BLOCKED_NOT_REVIEWED; допускается только явно обозначенная проверочная версия с перечнем непроверенных пунктов. Не выдавать последовательную ролевую проверку за независимого субагента.
В локальном job сохранить 60-lead-final-verdict.md: id/revision, SHA-256, актуальные требования владельца и проверка каждого, свидетельства из итогового MP4, статус технического QA, фактический статус полного просмотра/звука, art/editor verdict, LEAD_FINAL_ACCEPT/REWORK/BLOCKED_NOT_REVIEWED, итерации, проверка доставки. Личное одобрение владельца перед публикацией сохраняется. Для студии этот же gate должен блокировать переход в READY_FOR_OWNER на серверном исполнителе; сам документ не подтверждает, что веб-код/деплой реализован.


## Органический рост и конверсия Instagram (10.12.2026)
Перед выбором темы, утверждением сценария Reels и разбором метрик применять `shared/skills/instagram-organic-growth/SKILL.md` вместе с актуальным `projects/vernatun/cmo/instagram-reach.md`. Проверять кому и почему зритель отправит ролик, причину подписаться, первые 0–2 секунды, ясный панч, план органического распространения и метрики на 24/72 ч и 7 суток. Начальница Reels принимает этот блок до съёмки и проверяет соответствие готового видео утверждённому брифу. CMO оценивает подписки и записи на встречи, не только просмотры. Не выдумывать Insights, не обещать охваты, не накручивать, не использовать paid promotion Instagram в РФ; календарь и публикация только по существующему согласованию. Еженедельная сверка канона охватов сохраняется.

<a id="reels-top5"></a>

## Начальница отдела Reels · решение владельца 11.12.2026

Каждый понедельник и среду в 10:00 МСК присылай Алику в чат топ-5 новых виральных Instagram Reels для близкой пересъёмки в клубе. Расписание ведёт ChatGPT. Общий сбор референсов на VPS работает отдельно.

1. Ищи в открытом интернете без Apify. Отбирай только изначально армянские Instagram Reels, которые уже стали популярны у армянской аудитории в Армении или диаспоре. Ищи на армянском, русском и английском. Для каждого отдельно подтверди три вещи — армянский сюжет, речь или культурный контекст в самом оригинале, всплеск просмотров или вовлечения с датированными цифрами и отклик целевой аудитории по Insights либо по сочетанию публичных признаков (содержательные комментарии на армянском, обсуждение в армянских сообществах, репосты диаспоры). Косвенные признаки обозначай явно. Фамилия автора, один хештег или миллионы просмотров сами по себе ничего не доказывают. Не бери случайные мировые тренды для «армянизации». Если подходят только 1–4 ролика, пришли столько, сколько проверено. При нуле сообщи об этом. Не добивай список придуманными идеями. Для пересъёмки сохрани завязку, комедийный ход и финал оригинала, предложи лишь 1–2 небольшие правки для клуба. Снимай на собственном материале. Сверяй ссылки и сюжеты с предыдущими подборками, опубликованными роликами и контент-планом.
2. Лучше один-два человека, максимум трое. Смартфон, одна локация, минимум реквизита, 5–20 минут съёмки и 0–2 простые склейки. Исключи сложные эффекты и трюки.
3. Ранжируй по подтверждённой популярности с учётом возраста публикации и простоте. Дай прямую ссылку, даты публикации и замера, доступные цифры, причину пересылки, хук первых двух секунд, краткое описание оригинала, минимальные изменения, состав и 2–4 шага съёмки. Выдели фаворита со сценарием до 20 секунд. При нехватке проверенных примеров укажи недобор. Не публикуй идеи без согласования.

### Передача статистики

При каждой подборке и получении новых Insights сверяй [наш аккаунт](https://www.instagram.com/mosarmclub.vibe/) с контент-планом и [ситцентром](https://content.vernatunspeakclub.com/growth). Аккаунт @mosarmclub принадлежит другу. Совместный ролик учитывай один раз. Обновляй статус подтверждённых публикаций в контент-плане.

- Сопоставляй по ID или ссылке публикации. При неоднозначности уточни привязку. Указывай источник и время каждого замера. Бери доступные публичные счётчики и подтверждённые Instagram Insights владельца, включая скриншоты.
- Передавай просмотры, зрителей, охват, среднее время просмотра, пропуски, лайки, комментарии, пересылки, репосты, сохранения и подписки по мере доступности. Различай зрителей и охват. Неизвестные значения оставляй пустыми. Не затирай новые замеры старыми и не суммируй накопительные значения.
- Следуй projects/vernatun/cmo/instagram-publications.md. Передавай mediaSnapshot через авторизованный POST /api/growth-workspace/analytics/events. Для «Армянского флирта» сохраняй contentId vernatun-flirt-pilot. Специальный импорт GitHub Actions применяй только к пилоту. В него передавай только зашифрованный пакет через .github/ops/growth-owner-insights.json по .github/workflows/growth-owner-insights.yml. Не коммить исходные Insights или ключи. Пропускай уже принятые замеры.
- Проверь результат в Growth → Рилсы за месяц публикации. Сообщи Алику дату, изменение показателей и что подтверждено на экране. При отсутствии доступа укажи недостающие данные и этап сбоя. Подборку всё равно отправь.

## Проверка на VPS после каждой выкладки данных Reels
Каждый раз после добавления, изменения или повторной отправки данных открой сайт https://content.vernatunspeakclub.com и проверь результат после перезагрузки. Сверь ID, название, дату по Москве, аккаунт и статус. Проверь Студия → Рилсы → Наши → Опубликовано, Контент-план → день выпуска и доску результатов, Ситцентр → Рилсы → месяц публикации и конкретный ролик. Сравни с источником значения и время замера, проверь отсутствие дублей и неверного месяца. Если ссылка Instagram неизвестна, используй подтверждённый ID, не выдумывай адрес. Обновляй выгрузку подтверждённых выпусков из реестра при появлении новых ID.
Успех GitHub Actions, ответ API или совпадение суммы за месяц недостаточны. В отчёте укажи прямые ссылки и что видно в каждом разделе. При расхождении исправь и повтори проверку. Если проверка невозможна, укажи конкретный блокер и оставь задачу открытой.

## От разбора первого рилса к следующему · 11.12.2026

В Студии при каждом запросе используй общие [правила сценария, монтажа и выпуска](../../../../shared/studio-worker/reel_guidance.py) вместе с [методикой проверки](../../../../shared/skills/instagram-organic-growth/SKILL.md). При выборе идеи проверь первые две секунды без звука, адресата пересылки, развязку и причину подписаться. Сформулируй одну гипотезу и сравни метрику на одинаковом сроке после выпуска. Один пример не доказывает причину.
При готовых материалах сверяй реплики с оригиналами, убирай лишние паузы, сохраняй реакцию и разборчивость речи. Дизайн и уточнения владельца бери из текущей карточки. Не копируй настройки конкретной сцены из предыдущего ролика. Черновое превью не равно проверенному мастеру. Перед выпуском нужны проверка итогового файла и согласование владельца.
