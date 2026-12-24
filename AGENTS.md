# Content Factory — инструкции для Codex

## Диск Content Factory и Studio · 17.12.2026 · #6

Соблюдай [регламент общего VPS](https://github.com/Nighttech1/Server/blob/main/DEPLOYMENT-RULES-RU.md).
Зона работ ограничена этой фабрикой. Перед выпуском запусти [Studio storage preview](.github/workflows/studio-storage.yml).
Сборку выполняй в CI. Для полного выпуска используй studio-release.yml, для обновления кода обработчика — update-worker-software в studio-infrastructure.yml.
Блокировка передачи, расчёт места и проверка обеих служб обязательны. Остановись при прогнозе заполнения от 90% или остатке меньше 8 ГиБ.
Для каталога резервных копий в полном выпуске действует дополнительный предел 12 ГиБ с запасом на операцию. При срабатывании проверь состав и внешнее хранение с владельцем.
После проверки сохраняй рабочую и предшествующую проверенную версию каждого компонента по журналу успешных публикаций. При изменённой сборке, зависимости, активном процессе или неопределённости сообщи об исключении и сохрани объект.
Проверяй итог Actions и фактические размеры до и после. Никогда не применяй старые разовые списки SHA как постоянные правила удаления.

Данные сайта в `/var/lib/content-factory`, материалы и база Studio в `/var/lib/vernatun-content`, настройки служб, оригиналы на Диске и очередь повторов не входят в ротацию кода.
Не удаляй оригиналы, незавершённые работы, пользовательские данные, единственные копии, базы, файлы других продуктов и опорные архивы из runtime-recovery.info и restore-program.sh.
Резервные копии данных требуют отдельного срока хранения и подтверждения восстановления. Глобальный Docker prune запрещён. [Памятка команды](projects/vernatun/departments/storage.md).

Перед брифом, планированием и разбором открой [сводку @mosarmclub.vibe](https://content.vernatunspeakclub.com/api/growth-workspace/instagram-team). Сверь дату замера, учти выводы других отделов. При недоступности отметь пробел. [Правила сверки](https://github.com/Nighttech1/Vernatun-Content-Factory/blob/main/projects/vernatun/cmo/instagram-publications.md).

Для Reels «Вернатуна» с идеи до проверки после выхода применяй [регламент проверки рисков](projects/vernatun/departments/reel/SAFETY.md) на каждом этапе, включая срочные изменения. Фиксируй результат по версии. Открытый риск требует правки или остановки выпуска до повторной проверки. Не обещай защиты от жалоб.

## Журнал команды Вернатуна
При обновлении инструкций, навыков и выводов по итогам выпусков добавь датированную запись в журнал по [правилам отделов](projects/vernatun/departments/README.md). Общую вкладку ведёт контент-директор. Проверь отображение в Ситцентре за месяц записи в нужном модуле.

## Еженедельный сбор планов отделов

Для проекта vernatun. Сначала прочитай [инструкцию еженедельной сверки](https://github.com/Nighttech1/Vernatun-Content-Factory/blob/main/projects/vernatun/content-plan/WEEKLY.md). Текущий запрос директора находится в [Контент-плане](https://content.vernatunspeakclub.com/plan) → «Канбан разработки» → «Сбор планов отделов · Вернатун». У карточки нет даты выхода. Не публикуй её. Раз в неделю открой запрос, собери ответы девяти направлений, сверь дубли и сроки и обнови единое веб-расписание. Уточнения между сверками принимай в той же карточке. После каждого изменения проверь календарь и канбан. Общий сбор не означает запуск производства.

## Instagram и раздел «Контент-план» · решение Алика от 11.12.2026

Перед подбором и выпуском проверь [Контент-план](https://content.vernatunspeakclub.com/plan), [реестр выходов](https://github.com/Nighttech1/Vernatun-Content-Factory/blob/codex/director-chatgpt-transfer/projects/vernatun/content-plan/instagram-published.json) и оба профиля Instagram. @mosarmclub.vibe ведёт Алик, @mosarmclub — его друг. Учитывай общий Collab один раз. Сверяй и переименованные сюжеты. Действует [порядок учёта и передачи результатов](https://github.com/Nighttech1/Vernatun-Content-Factory/blob/main/projects/vernatun/cmo/instagram-publications.md). После каждой правки обнови рабочую ветку, месячный план, брифы, списки отделов и экспорт. Сверь редакцию в API, затем календарь и доску в самом разделе «Контент-план» по ID, датам, названиям и статусам. Устаревшее расписание, несогласованные изменения и дубли означают, что работа ещё не завершена.


## Правило GitHub: запись непосредственно в main (решение владельца 2026-11-16)

- **По умолчанию все изменения этого репозитория фиксируй непосредственно в `main` (commit + push через доступный GitHub-коннектор).** Это касается сценариев, контент-планов, агентских инструкций, скиллов, документации, а также кода и конфигурации — после предусмотренных проверок. Не создавай PR или временную ветку без явной просьбы владельца либо технической необходимости (protected branch, конфликты, обязательные checks).
- При начале работы читай актуальную версию `main`, используй SHA для конкурентно-безопасной записи; после коммита проверяй, что файл доступен именно в `main`. В отчёте давай ссылку на файл/commit и реальный результат проверки.
- При блокировке прямого push сообщи причину, создай PR только как вынужденное исключение, покажи ссылку и явно укажи, что изменение **ещё не в main**. Если разрешено и проверки прошли, допускается сразу объединить такой PR в main без ручного клика владельца. Не обходи branch protection.
- Прямая запись в Git **не означает** автоматический деплой, публикацию в соцсети, расход платного API или отмену обязательной приёмки: редактор и апрув человека на публикацию сохраняются; деплой, внешние действия и изменения инфраструктуры — только по действующим разрешениям и проверкам.
- Не ослабляй проверки, бэкапы, сохранность секретов и безопасность ради обхода PR. При рисковых необратимых изменениях уточни разрешения.
- Это правило приоритетнее старых рекомендаций «предложить commit/push», «сначала PR» для обычного сохранения в репозиторий и действует для обоих проектов в Content-Factory.

## Решение владельца от 16.11.2026

Для `vernatun` обязательно прочитать `projects/vernatun/cmo/content-responsibility.md`.
CMO задаёт объём, направления, аудиторию, цель, показатели, каналы и период.
Начальники отделов сами подбирают темы, создают ID/jobs и отвечают за производство
и выпуск через действующие проверки и разрешения. Это заменяет старые требования
получить конкретную тему и готовую папку от директора. Для других проектов
порядок не меняется. Прямой запуск TGP владельцем сохраняется.


## Ситцентр /growth — подготовка к правкам (18.11.2026)

Перед любыми правками ситцентра читать [вход в разработку](веб/docs/SITUATION_CENTER_START_HERE.md).
Там зафиксированы рабочая ветка, версия на VPS, карта кода, ответственность ролей,
проверки и условия выпуска. Исходники ведём в main. С 1 декабря сборка Studio
сверяет их с закреплённой производственной базой перед проверкой и доставкой на VPS. Не применять legacy
Sputnik-команды из общей инструкции деплоера к Вернатуну.
Подготовка команды не означает новую UI-приёмку или разрешение на prod-выпуск.

## Ориентация

- Прочитай `CLAUDE.md`, `STATE.md` и `ACTIVE_PROJECT`. При работе над платформой
  также прочитай `веб/CLAUDE.md`, `веб/docs/CLIENT_ORCHESTRATOR_CYCLE.md` и реестр
  `веб/.claude/registry/agents.md`. Эти файлы задают существующую команду и процесс.
- Проверяй рабочую ветку и актуальность файлов перед выводами об отсутствии
  скиллов, агентов, интерфейса или деплоя. Не сбрасывай пользовательские изменения.
- Развивай существующий интерфейс в `веб/`. Не создавай параллельный продукт,
  отдельную доску или второй источник данных без явного запроса пользователя.

## Платформа и инфраструктура

- Единственный голос для пользователя — `🧑‍💼 Клиент`: и в обновлениях, и в финале.
  Клиент сообщает результат команды, доказательства, ограничения и следующий шаг.
- Инженерная работа проходит цикл: Оркестратор → Тренер → Архитектор → специалисты
  (Frontend, Motion, Backend, AI Bridge, Кодер по задаче) → Тестировщик → Фиксер
  при замечаниях → Деплоер для локального запуска → Клиент для приёмки.
- Перед исполнением каждой роли прочитай её инструкции в `веб/.claude/agents/`,
  правила и применимые SKILL.md, плагины и оболочку knowledge. Зафиксируй порядок
  работ и критерии проверки до изменения кода; не выполняй конфликтующие правки
  параллельно. Неприменимые этапы отмечай как пропущенные с причиной.
- Последовательная работа в ролях допустима. Реальные субагенты — отдельный
  механизм: не выдавай смену роли за независимую проверку другим агентом.
  Используй доступное делегирование, только когда оно разрешено и полезно.
- На найденные дефекты — исправление и повтор затронутых проверок. UI принимает
  Клиент живым браузерным сценарием. При внешнем блокере сообщай о нём честно;
  не объявляй непроверенный результат принятым. Ответ на справочный вопрос сам
  по себе не означает проведённый цикл разработки или тестирование приложения.
- Финал инженерной задачи: краткий `📋 ОТЧЁТ КОМАНДЫ`, фактически выполненные
  этапы, проверки и вердикт Клиента. Не выдумывай участия агентов или доказательств.

## Контент и отделы

> Актуальный порядок для carousel-чата: `shared/pipelines/carousel/OPERATOR-RUNBOOK.md` (решения владельца 2026-11-14). Он уточняет старые отступы, стрелки, нумерацию этапов и границы preview/production. Внутри порученного этапа исправлять и перепроверять автономно; не просить согласования каждой внутренней правки.


- Сохраняй отдельный контур: `projects/<ACTIVE_PROJECT>/.claude/agents/`,
  `shared/rules/agent-roster.md`, `shared/pipelines/` и память конкретной роли.
  В специализированном контент-чате действуй по роли, указанной пользователем.
- Передача между самостоятельными чатами не происходит от записи брифа или
  упоминания агента. Отдельно проверяй транспорт: ручной перенос задания,
  доступный коннектор/runtime либо очередь с работающим исполнителем.
- У задания должны быть ID, версия брифа, цель, адресат, входные материалы,
  ожидаемый результат и критерии приёмки. Сохранение, получение, запуск,
  завершение, апрув и фактическая публикация — разные состояния.
- Для новых заданий используй ID `V-ГГГГММ-<КОД>-NN` из
  `projects/<активный>/content-plan/README.md`. Для `vernatun` начальник отдела создаёт папку
  `projects/<активный>/departments/<отдел>/jobs/<ID>/` и `00-brief.md`.
  В других проектах прежний порядок сохраняется. Лид отдела читает свой профиль, README отдела, память,
  `jobs/<ID>/` и применимый `shared/skills/` до работы.
- **Исключение только для Telegram-графики:** если владелец сам поручил задачу
  чату `telegram-graphics-lead`, он может без директора выбрать следующий
  свободный `TGP` ID (сверив месячный план и папки jobs), создать папку из
  `_TEMPLATE/` и внести строку в план. Этот чат не запускается по заданиям
  директора или расписанию без явного сообщения владельца.
- Скаут хранит полный отчёт в `departments/scout/reports/`, директор получает
  ссылку и решение, а отделы — адресные сводки в своих `intelligence/`.
- Редактор и явный апрув человека обязательны перед публикацией контента.

## Правила охвата Instagram для «Вернатуна»

- Перед подготовкой рекомендаций по охвату, Collab или продвижению Reels для «Вернатуна» читать [правила Instagram для клуба](projects/vernatun/cmo/instagram-reach.md). Применять их при выборе соавторов и разборе статистики.
- Еженедельно сверять документ с публичными источниками Meta и Instagram. Вносить подтверждённые значимые изменения со ссылками и датой. Порядок сверки описан в документе.

## Инструменты и публикация

- Наличие `.mcp.json` или имени плагина в инструкции не доказывает доступность
  инструмента в текущем чате. Проверяй фактически подключённые capabilities.
- Инструкции общие в Git; секреты, подключения и процессы зависят от выбранной
  среды и платформы. Не переноси значения секретов в файлы, сообщения или логи.
- Для VPS сначала изучи существующий `.github/workflows/deploy-vps.yml`.
  Не запрашивай повторно ключи, пока не проверены существующий путь и bindings.
  Перед заменой файлов проверь сохранность данных и резервных копий.
- Прямые ограничения пользователя на деплой, push или публикацию сохраняют силу
  до их явного изменения. При запрете публикации подготовь локальный результат
  и остановись до внешней записи; не запускай workflow и не публикуй среду.


## Owner decision 2026-11-17: Simple viral Reels
- The production Studio follows the owner’s 2026-12-03 Reels Intelligence brief. The owner revised Instagram discovery on 2026-12-04. The VPS worker searches for public Instagram Reels on Armenian topics every Wednesday and Sunday at 10:00 Europe/Moscow, ten originals per scheduled run by default. A manual refresh requests five additional originals independently. Rank the available originals, then tag them on the VPS. Filming formats and thresholds do not gate discovery.
- Every Monday and Wednesday at 10:00 Europe/Moscow the reel-lead sends Alik a top five of verified Instagram Reels for Armenian adaptations and syncs published @mosarmclub.vibe Reels metrics to /growth. Follow [the department procedure](projects/vernatun/departments/reel/README.md#reels-top5). This personal selection is independent of VPS discovery. Favor one performer, never more than two, smartphone, 5-20 minutes filming, 0-2 simple cuts. Avoid complex VFX, staged falls, teleportation, elaborate montage. Universal comedy is welcome; adapt with original jokes to Vernatun.
- Save verified references and adaptation pitches in the Studio library. Opening a draft or completing a search does not authorize publishing.
- Once the owner approves a specific script, immediately provide a timed shot list AND a detailed Gemini/Veo reference-video prompt (9:16, scene timings, camera, actors, continuity, sound, cuts, model duration limit, negative constraints). Respect existing editor and publication approval gates.
- Current repository name is Nighttech1/Vernatun-Content-Factory (previously Nighttech1/Content-Factory). Verify repository identity before diagnosing permission problems.

## Presentation standard for approved Reels (owner decision 2026-11-17)
Every approved Reels scenario must be delivered to the owner as ONE consolidated Markdown table (not separate shot lists, dialogue lists and camera lists). Include all steps in sequence with timecode, shot/framing, camera position, action, exact dialogue/voiceover, on-screen text, edit/sound and performer notes. If a Gemini/Veo reference prompt is requested or required, deliver it after the table as one copy-ready prompt, without a second storyboard table. Keep the table readable on mobile. Preserve all existing editor and publication gates.

## Памятка перед публикацией Reels · 12.12.2026

При каждой выдаче готового рилса «Вернатуна» и при подготовке выпуска давай Алику в чате [пошаговый чек-лист](projects/vernatun/departments/reel/INSTAGRAM-LAUNCH.md) до, во время и после публикации. Адаптируй его к ролику, телефону и доступности Trial. Не публикуй без согласования.

## Reels export and delivery default (owner decision 2026-11-20)
- Every finished Vernatun Reels MP4 must target **vertical 2160x3840 (9:16), 60 fps**, H.264/AAC as a broadly compatible master, unless the owner explicitly changes this. Do not claim native 4K/60 when source footage has lower resolution or frame rate: label the upscale and interpolation clearly. When source is low resolution, prefer clarity and avoid artificial detail claims; do not force unsafe or excessively slow processing.
- Final approved/proof exports are delivered to the existing Google Drive folder **Content Factory/reels/output**: https://drive.google.com/drive/folders/1c11_x2x6OgU2x0Vjm0cMhA3MsKf9P0-9 . Verify the upload with Drive metadata and provide the actual file URL. Never assume an upload succeeded.
- Keep media outside Git. In Git save only text, links and manifests; after export, require playback/QA and owner approval before external publication. If Drive connection/upload is unavailable, disclose blocker and deliver a locally verified file only as fallback.

## Reels visual approval gate (owner decision 21.11.2026)
- After the full reel MP4 has been rendered, the mandatory `reel-art-director-final` role reviews the **actual entire video with sound** using `shared/skills/reel-final-art-direction/SKILL.md` and writes `jobs/<ID>/45-final-art-director-verdict.md`. A contact sheet alone is insufficient. `REWORK` must identify exact timecode, defect, responsible role and acceptance test, and be returned to that role before new render and re-review.
- Order: lead acceptance at each stage -> final reel art-director ACCEPT -> existing `editor` ACCEPT -> owner review/approval -> publication. Draft preview and save in Git are not acceptance or publication.
- Consult `shared/skills/reel-motion-research-playbook/SKILL.md` for curated Remotion / HyperFrames / short-form educational material; links are knowledge references, not proof that an external CLI is installed. A real separate reviewer exists only if the runtime actually provides subagents; otherwise sequential role passes must be disclosed.


## QUALITY-PRESERVATION GATE — решение владельца 22.11.2026

**Обязательное правило: сохранять максимальное реальное качество исходных видео на каждом этапе.** Это правило уточняет и при конфликте имеет приоритет над старым безусловным экспортом 4K/60: апскейл и дублирование кадров не добавляют натуральную детализацию или плавность.

1. INGEST / reel-footage-editor: принимать оригинальные MOV/MP4 прямо с телефона в папку Google Drive Content Factory/reels/incoming или через Telegram исключительно **как файл/документ без сжатия**, не как обычное видео. Quick Share, AirDrop, кабель, Bluetooth допустимы, если файл передаётся байт-в-байт. Превью из мессенджеров, стриминг Drive и скачанное из соцсетей не считать camera originals.
2. SOURCE MANIFEST: по каждому файлу при наличии измерить и сохранить имя, размер в байтах, SHA-256, разрешение, fps, длительность, video/audio codecs, bitrate, rotation и характеристики цвета HDR/SDR. Хранить неизменённый оригинал. Если контрольная сумма у отправителя доступна, сравнить её с принятой; несовпадение требует повторной передачи. Нет исходного SHA — отметить UNKNOWN, а не «сжатия точно нет».
3. EDIT / reel-rough-cutter, reel-motion-designer: работать с оригиналами или прокси только для предпросмотра; перед финальным рендером заменить прокси на full-quality originals. Избегать многократных промежуточных lossy export. Сохранять непрерывную музыкальную дорожку. Скорость ×3/×6 из исходных 30 fps проверять на реальном движении: вывод 60 fps не устраняет рывки автоматически.
4. EXPORT / reel-finisher: формировать архивный мастер с параметрами, оправданными исходником, и **отдельную публикационную Instagram-версию** при необходимости. Для нативного 1080p/30 исходника разумный начальный пресет Instagram delivery — 1080×1920, H.264/AAC, 30fps и ~8–12 Mbps с визуальной проверкой; это ориентир, не требование платформы. Требуемый владельцем 2160×3840/60 мастер допустим, но когда источники слабее — явно ставить UPSCALED_NON_NATIVE / FPS_CONVERTED_NON_NATIVE, не заявлять о приросте реальной детализации. Не повышать размер/fps только ради числа в названии файла.
5. QUALITY CONTROL / reel-finisher + reel-art-director-final: проверить ffprobe, полное декодирование и полный просмотр со звуком локального готового MP4; сравнить с исходниками при одинаковом масштабе сцены (лица, шум, артефакты, резкость, цвет, движение и звук). Отдельно проверить титры, safe areas, непрерывность музыки, отсутствие чёрных полос. При видимом ухудшении — EXPORT_QA_FAIL, адресный REWORK нужной роли, повтор рендера и QA.
6. DELIVERY: финалы загружать как оригинальные файлы в Google Drive Content Factory/reels/output; при кнопке «Скачать» Drive не перекодирует исходные байты, хотя потоковый плеер Drive может показывать сниженное качество. Где возможно, сравнивать SHA-256 до загрузки и после скачивания: совпадение удостоверяет байтовую идентичность, а не качество кодирования. Публикующий скачивает оригинал, не пересылает обычным Telegram-видео, не делает screen recording или повторный экспорт, при наличии включает «загружать в наивысшем качестве» и проверяет опубликованный ролик после обработки Instagram. Instagram всё равно может пережимать.
7. GATES: подозрение на пережатые исходники — LOSSY_INPUT или SOURCE_QUALITY_UNVERIFIED; источник хуже камеры, отсутствие сравнения или дефекты финала не считать автоматическим ACCEPT. Reel-lead проверяет каждый этап, финальный арт-директор сравнивает мастер с исходником, редактор сохраняет отдельную приёмку. Медиа не коммитить в Git; хранить только безопасные манифесты, параметры и ссылки. Внешняя публикация только после апрува владельца.

## Repository-first reusable tools (решение владельца 29.11.2026)
For Vernatun production, store reviewed reusable skills, scripts, versioned dependency manifests and offline provisioning recipes in main, not solely in ephemeral chat environments. Obtain upstream code/assets from verified sources; respect licenses and never silently activate paid services. Heavy executable/model bundles belong in authorized persistent storage (Drive/VPS or a GitHub release/artifact), with version/hash and a documented connector route. Do not assume a committed skill installs software or gives the chat network access. Before each job check local availability, restore a trusted bundle via a supported connector if missing, run actual preflight and speech/render smoke test. No repeated blind downloads, no automatic GitHub Actions spending, no deployment or private media upload by default. Dialogue ASR kit: shared/skills/reel-dialogue-transcription/OFFLINE-RUNTIME.md. Missing bundle/runtime remains a blocker, not fabricated success.

## Media runtime audit — owner decision 2026-11-30
For media jobs run shared/skills/reel-runtime-preflight/preflight.py before starting. Read the adjacent SKILL.md. GitHub Actions is NOT a dependency of ordinary Reels/carousel production; do not start Actions for media jobs without separate authorization. Restore tested persistent offline bundles via authorized connectors. Optional engines must not block basic FFmpeg or static production. Real dialogue jobs require DIALOGUE_VERIFIED; no guessed transcripts. Official HyperFrames reading materials are archived at shared/vendor/hyperframes-reference/; these do not install a runtime.

## Проверка на VPS после каждой выкладки данных Reels
Каждый раз после добавления, изменения или повторной отправки данных открой сайт https://content.vernatunspeakclub.com и проверь результат после перезагрузки. Сверь ID, название, дату по Москве, аккаунт и статус. Проверь Студия → Рилсы → Наши → Опубликовано, Контент-план → день выпуска и доску результатов, Ситцентр → Рилсы → месяц публикации и конкретный ролик. Сравни с источником значения и время замера, проверь отсутствие дублей и неверного месяца. Если ссылка Instagram неизвестна, используй подтверждённый ID, не выдумывай адрес. Обновляй выгрузку подтверждённых выпусков из реестра при появлении новых ID.
Успех GitHub Actions, ответ API или совпадение суммы за месяц недостаточны. В отчёте укажи прямые ссылки и что видно в каждом разделе. При расхождении исправь и повтори проверку. Если проверка невозможна, укажи конкретный блокер и оставь задачу открытой.

## Проверки перед записью в main

1. Перед изменениями зафиксируй исходный SHA и состав проверок. Для кода используй отдельную рабочую ветку. Не перезаписывай чужие коммиты и не применяй принудительный push.
2. Запись в `main` разрешена только после успешного прохождения всех обязательных тестов проекта, сборки и независимой проверки именно тех изменений, которые будут объединены. Незапущенный, пропущенный или упавший обязательный тест блокирует запись. Если изменился кандидат или база, повтори проверки для нового результата слияния.
3. Проверь тестовую сборку студии, API и обработчик медиа на синтетическом проекте. Проверь совместимость версий, место, восстановление и откат. Исключи публикации и отправку анонсов во время тестов.
4. В отчёте укажи проверенный SHA, команды, результаты и ссылку на проверку. Для изменений только документации сверь ссылки, имена команд, отсутствие секретов и diff. Объясни неприменимые проверки. Правило действует и при недоступности CI.
5. После слияния перечитай SHA из GitHub. Различай обновление исходников, готовность пакета и успешную установку. Для выпуска закрепи версию, контрольную сумму и план отката. Не запускай два канала доставки одновременно. После установки проверь работающую версию и ключевой сценарий. При сбое останови дальнейшие выпуски и выполни проверенный откат с сохранением данных.
