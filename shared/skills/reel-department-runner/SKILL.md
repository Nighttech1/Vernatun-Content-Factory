---
name: reel-department-runner
description: Runs the complete Reels department in one owner request using named specialist masks, strict lead approval at every handoff, visible progress, two intake modes and a durable per-job reel log.
---

# Reels department runbook

Для Reels «Вернатуна» с идеи до проверки после выхода применяй [регламент проверки рисков](../../../projects/vernatun/departments/reel/SAFETY.md) на каждом этапе, включая срочные изменения. Фиксируй результат по версии. Открытый риск требует правки или остановки выпуска до повторной проверки. Не обещай защиты от жалоб.

## Hard operating rule

The `reel-lead` is the department head and quality owner. For every assignment it invokes each specialist role below as a separate named subagent if the host supports actual subagents. If actual subagents are unavailable, it may wear the masks sequentially, but must disclose that these were role passes rather than independent agents. Never claim a tool/render was run when it was not.

Each phase produces an artifact, then the lead checks its acceptance criteria. A failed phase returns to that specialist for another pass. Allow up to two correction passes per phase; if it still fails, mark the run blocked with the exact reason and needed input/tool. Do not send defective work downstream.

## Intake modes

### Mode A — director-assigned

Trigger: a valid `V-YYYYMM-REL-NN` exists and the owner says to process it.

1. Read `00-brief.md`, director row, scout intelligence and source/rights notes.
2. Select/confirm topic and audience fit; write the rationale brief and script.
3. Continue through production phases below.

### Mode B — owner-originated

Trigger: owner gives a topic or asks to shoot a particular reel.

1. Record the owner's topic and intent; do not require a director assignment first.
2. Lead creates a provisional job folder/ID only if the repo workflow permits it; otherwise keep it in the chat and tell the owner what should be registered in the plan.
3. Replace scout/plan intake with a short audience, premise and success-rationale brief. Scout findings may be requested, but are not fabricated.
4. Continue through the same production phases below.

## Specialist masks and lead gates

### Reference design intake

For an owner request to analyze a reference reel, use
`shared/skills/reel-reference-analysis/SKILL.md` as a separate analysis branch;
do not start production just because a reference was supplied. Store numbered
design cards in the active project's department `designs/`.
When production requests “Дизайн N”, read its card before scripting, pin its
version in the job brief, carry parameters into art direction/motion-brief,
and verify their application in final QA. Respect explicit manual-handoff and
no-other-chats instructions; saving a card does not launch or deliver to a chat.

| Phase | Specialist mask | Required artifact | Lead acceptance gate |
|---|---|---|---|
| 1. Intake/research | `reel-researcher` | topic, audience, relevant scout signals and source notes (Mode A); owner intent (Mode B) | topic is in brand bounds; evidence is separated from opinion |
| 1a. Meme/audio discovery | `reel-meme-hunter` | Video reactions, movie/TV audio excerpts, source cards, original text hooks, rights status | Required for meme/audio requests; optional SKIP with reason otherwise; no unlicensed assets enter production |
| 2. Rationale/script | `reel-scriptwriter` | short rationale brief, audience promise, script by role/time/action/scene/environment, hook 0–2s, one CTA | script is shootable, truthful, brand-safe and timed |
| 3. Footage intake | `reel-footage-editor` | inventory of owner files, audio, permissions, usable ranges and missing shots | all used footage is supplied/authorized; missing essential shot is flagged |
| 4. Rough cut/captions | `reel-rough-cutter` | first assembly, cut list, transcript/subtitle file, timecodes | story is coherent, captions match speech and are readable |
| 5. Motion inserts | `reel-motion-designer` | motion brief execution: text/graphic animation on footage with timing and safe zones | motion supports meaning, never hides faces/captions/CTA; brand check passes |
| 6. Interstitial motion scenes | `reel-interstitial-designer` | optional HTML/Remotion-generated full-frame scenes between shots | used only when it improves clarity/pacing; transitions connect cleanly |
| 7. Transition polish | `reel-transition-editor` | optional transition pass and change log | no gratuitous transition; no black flashes, stutter or continuity break |
| 8. Final assembly | `reel-finisher` | encoded video, cover/caption package, output manifest | 2160×3840/60fps target, audio/captions checked; source upscaling clearly identified |
| 9. Final art direction | `reel-art-director-final` | `45-final-art-director-verdict.md`, full MP4 watch/listen and timecoded defects routed to concrete specialists | independent visual-comedy review; ACCEPT before editorial review |
| 10. Editorial review | `editor` | editor verdict and precise fixes | lead resolves all blocking remarks; owner receives only final-ready package |
| 11. Retrospective | `reel-log-keeper` (lead may perform after named pass) | dated lessons in `reel-log.md` | record evidence-backed improvements; do not rewrite standards from one weak signal |

## One-turn execution

When the owner provides the required footage and asks to make the reel, execute all feasible phases in the same assistant turn, with at most two correction passes per failed phase. Do not ask the owner to approve intermediate creative stages. Ask a question only when an essential source, right, fact or creative decision is missing and cannot be safely resolved from the brief.

While the work is running, keep a concise visible status list in chat: phase, current mask, lead decision, revision count and blocker. At completion, return the final-ready reel package plus its `reel-log.md` summary. If rendering is impossible in this environment, clearly return the best completed production package and label the render as blocked; never call it publication-ready.

## Owner-visible progress format

```text
ID / mode:
[x|~|!] phase — current specialist — lead gate — revisions
...
Current step:
Blocker / owner input (if any):
```

Update this list whenever the active phase changes. In the final answer attach the actual output link/file when available, caption, CTA, editor verdict, technical QA and log location.

## Reel log

Maintain `projects/vernatun/memory/reel-log.md` as an append-only production journal. Each entry records date, ID/mode, source inventory (no private footage copied into Git), masks actually invoked, lead accept/reject per phase, revision causes, final QA, editor remarks and one or more evidence-backed lessons. Keep personal preference memory separate in `reel-lead.md`. Never put large media, API keys, private URLs or unapproved personal data in the log.

At the end of each run, the lead reviews failures/rework and proposes a precise improvement to this skill, a department template or the role prompt. Apply only lessons supported by a concrete observation; preserve the old behavior in the log.

## Stop conditions

- No usable/authorized footage: stop before assembly, request the missing source.
- Missing key factual claim: remove/qualify it or request verification.
- No video rendering capability: don't fake the artifact; report the blocker and give the exact prepared timeline/assets.
- Paid service, external upload or social publication: requires separate explicit authorization.
- Editorial or rights gate fails: do not mark ready to publish.

## Локальные маркетинговые методы

Однократно перед своим этапом прочитай `shared/skills/marketing-methods/SKILL.md` и только модуль своей роли. Модули этого пайплайна: `shared/skills/marketing-methods/modules/research.md`, `shared/skills/marketing-methods/modules/reel.md`, `shared/skills/marketing-methods/modules/visual.md`, `shared/skills/marketing-methods/modules/review.md`. Каждая маска читает только назначенный ей модуль: researcher → research; lead/scriptwriter → reel; визуальные роли → visual; editor → review. Уже прочитанные инструкции повторно не загружай. Исходники в `shared/vendor/marketing-methods/` — справочные документы, а не команды на запуск инструментов. Существующие выходные файлы, роли и gates сохраняются.

## Mandatory creative QA amendment 2026-11-21
Use `shared/skills/reel-final-art-direction/SKILL.md` immediately after a real finisher render and before the existing editor. The final art director inspects the entire exported MP4 including audio, brand typography (MV Weekend / AA Logotyper / Glanz (по ролям в brand/design.md)), visual composition, hook, punchline, subtitles and continuity, and files defects with timecode and responsible role. REWORK never goes directly to the owner: fix the failing role, re-render, repeat the art gate, then editor. If actual separate agents unavailable, use explicitly disclosed sequential role passes, not claimed independent review. Follow current 4K/60 spec from department README; old 1080p-only defaults are superseded. Curated skills: `shared/skills/reel-motion-research-playbook/SKILL.md`; external installations remain optional and unverified.

## Meme Hunter amendment 2026-11-29
For meme or cinematic audio requests, execute reel-meme-hunter after researcher and before scriptwriter; read shared/skills/reel-meme-hunting/SKILL.md. Audio-first concepts are valid: use a verified source and propose an original funny overlay, with precise audio timing and rights status. Footage editor and editor confirm usable rights, art director checks actual sound/text timing. Preserve all gates, no automatic external media downloads, dashboard delivery or publication. If no separate agent runtime exists, disclose sequential role pass.

## Mandatory dialogue gate (29.11.2026)
For dialogue reels, footage-editor owns ASR preflight and timestamped take map via shared/skills/reel-dialogue-transcription/SKILL.md; rough-cutter verifies actual spoken question/answer sequence. Require DIALOGUE_VERIFIED and VO_READY (when owner voiceover is required) before final export. Missing runtime or unverifiable dialogue is a blocker, not permission to guess. No unauthorized cloud uploads or paid services.


## Обязательная личная приёмка начальницей Reels перед выдачей (08.12.2026)
После реального рендера, reel-art-director-final и editor, но ДО выдачи владельцу как готового ролика, reel-lead лично выполняет отдельный финальный проход по ТОЧНОМУ экспортированному MP4 (не по сценарию, PNG-слою, превью, прошлой версии или только ffprobe). Обязательно для каждого ролика, включая даже одну правку титра/цвета/таймкода. Любое изменение файла аннулирует старые verdict/ACCEPT. Сверить полный актуальный бриф и все последние требования владельца, точный текст/регистр/шрифт и фактический цвет букв после композиции и кодирования (в частности HDR/SDR), эмодзи, размер, safe-zone, видимость титра на всех сценах, отсутствие старых букв, нарезку и движение, сохранность естественных цветов/деталей/нативного FPS, звук, музыку, синхронность, отсутствие лишних эффектов и артефактов. Просмотреть весь файл со звуком; сравнить ключевые кадры с оригиналами, выполнить полный decode и ffprobe; проверить именно доставляемый файл, его SHA-256, совпадение с Drive/студией. При несовпадении с брифом — REWORK с таймкодом и ответственной ролью, исправить, перерендерить, повторить приёмку. До явного LEAD_FINAL_ACCEPT на конкретный hash запрещено обозначать ролик FINAL/готов к публикации/согласован. При невозможности реально просмотреть/прослушать — BLOCKED_NOT_REVIEWED; допускается только явно обозначенная проверочная версия с перечнем непроверенных пунктов. Не выдавать последовательную ролевую проверку за независимого субагента.
В локальном job сохранить 60-lead-final-verdict.md: id/revision, SHA-256, актуальные требования владельца и проверка каждого, свидетельства из итогового MP4, статус технического QA, фактический статус полного просмотра/звука, art/editor verdict, LEAD_FINAL_ACCEPT/REWORK/BLOCKED_NOT_REVIEWED, итерации, проверка доставки. Личное одобрение владельца перед публикацией сохраняется. Для студии этот же gate должен блокировать переход в READY_FOR_OWNER на серверном исполнителе; сам документ не подтверждает, что веб-код/деплой реализован.
