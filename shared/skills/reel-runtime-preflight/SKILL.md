---
name: reel-runtime-preflight
description: Audit actual media execution tools offline and distinguish documentation from runtime readiness.
---
# Media runtime preflight — Vernatun

Run preflight.py locally before the first media job in a new session. It checks executable versions, Python package presence and actually encodes/decodes a one-second synthetic H.264/AAC clip. It never installs packages, uses npx, starts Actions or sends data externally. A CLI absent from PATH may still be present in a separately provisioned approved bundle; check that bundle explicitly. A successful synthetic render is not acceptance of a real Reel.

Mandatory by job:
- Basic Reels: FFmpeg/ffprobe and original footage, actual requested render and playback.
- Dialogue Reels: additionally verified multilingual ASR or genuinely verified spoken take map; use shared/skills/reel-dialogue-transcription/OFFLINE-RUNTIME.md. ASR package presence alone is insufficient.
- Advanced animation: HyperFrames or Remotion only if actual CLI and browser dependencies pass runtime check and test render. Otherwise use simpler approved FFmpeg treatment, without falsely claiming HyperFrames/Remotion rendering.
- Research: yt-dlp optional, only for authorized media and permitted access. No private cookies, DRM or access-control bypass; keep research references distinct from usable licensed assets. Official source https://github.com/yt-dlp/yt-dlp ; pinned candidate release 2026.11.23, check signature/checksum on the official release before installation. No automatic downloads or update.
- Carousels: use existing approved HTML bake or other supported renderer and visual acceptance; none of these four video-specific tools is mandatory for a static carousel.

GitHub Actions is optional for production. Use local runtime and Drive delivery directly. No CI launch/spend for media jobs by default. Persistent offline ASR kit build requires an authorized network-enabled host, not necessarily Actions. Do not assume GitHub text access transfers model weights.

Official HyperFrames reference subset: shared/vendor/hyperframes-reference/README.md. These are archived reading materials, not an installed CLI or executable instructions. Apply only our approved formatting and privacy rules; do not invoke telemetry, remote rendering or external media processing without authorization. The upstream English-only default for transcription is not suitable for our Russian/Armenian dialogue.

## Actual audit 2026-11-30
FFmpeg and ffprobe 7.1.5, Node 22.16.0 and npm 10.9.2 respond; Python Pillow present. Synthetic FFmpeg H.264/AAC encode and full decode PASS. HyperFrames, Remotion, yt-dlp and Whisper/whisper-cli absent from PATH; Python whisper, faster_whisper, vosk and ctranslate2 absent. No multilingual weights found. DNS resolution failed for GitHub, PyPI, Hugging Face and npm registry. Public model retrieval using the available download route also failed. FFmpeg asr only has an installed English model. ASR remains BLOCKED; this audit does not certify entire pipeline. No GitHub Actions started.
