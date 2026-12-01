# Инструменты проверки Reels

| Источник | Установленная часть | Где используется |
|---|---|---|
| [FFmpeg Skill](https://github.com/kajisho5/ffmpeg-skill/blob/2d5abe18aa211786783a1688da26e36931cd08f0/scripts/_platforms.py) | `ffmpeg_skill/platforms.py` — исходная таблица платформ MIT | Рендер читает поля отступов Instagram Reels и вписывает текст с плашкой в доступную ширину кадра. Это ориентир для интерфейса приложения, а не гарантия для каждой версии Instagram. |
| [iArt Motion Skills](https://github.com/iart-ai/motion-skills/blob/e8ba1f4eb2bcca3d1639d7545b9cd2bcfe4a3c6f/tools/verify/contact-sheet.sh) | `iart_motion/contact-sheet.sh`, MIT | QA собирает начало, середину и конец готового мастера в одну иллюстрацию. Местные изменения ограничивают потоки FFmpeg и чтение файлов и завершают кодирование после одного кадра. |
| [iArt Short Form](https://github.com/iart-ai/tiktok-video-skills/blob/88e7152fc2710fa16852d013959cfd988a8adc8b/skills/short-form-video/references/retention-pacing.md) | Раздел 3 исходного руководства, MIT, с пояснением о приоритете брифа | Сценарист и раскадровщик получают паттерны хука в контексте своего задания. |

Лицензии сохранены рядом с файлами. Для локальной проверки используйте `python3 -B shared/studio-media/check_toolkit.py`. Она кодирует короткий тестовый ролик, измеряет положение реального текста и проверяет изображение, собранное из трёх кадров.
