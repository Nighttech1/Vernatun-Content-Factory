#!/usr/bin/env bash
# One-time ONLINE build of a reusable offline Linux x86_64 ASR kit.
# No private media, tokens or cloud uploads. Run on an authorized Linux host.
set -euo pipefail
[[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]] || { echo "Linux x86_64 required"; exit 2; }
for tool in git cmake curl sha256sum ffmpeg python3 tar; do command -v "$tool" >/dev/null || { echo "Missing: $tool"; exit 2; }; done
fixture="$(cd "$(dirname "$0")" && pwd)/fixtures/ru-studio-check.ogg"
test -s "$fixture"
output="$(realpath -m "${1:-./vernatun-asr-bundle.tar.gz}")"
[[ ! -e "$output" ]] || { echo "Output already exists: $output"; exit 2; }
mkdir -p "$(dirname "$output")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
source_commit=96ec4d9823e9d0211944172da35f9f29134af990
model_revision=0b364b566045a405be7225ee1e415a073e04da77
model_name=ggml-small-q5_1.bin
model_sha=ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb
git init -q "$work/src"
git -C "$work/src" remote add origin https://github.com/ggml-org/whisper.cpp.git
git -C "$work/src" fetch --depth 1 origin "$source_commit"
git -C "$work/src" checkout --detach FETCH_HEAD
[[ "$(git -C "$work/src" rev-parse HEAD)" == "$source_commit" ]]
cmake -S "$work/src" -B "$work/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_EXAMPLES=ON
cmake --build "$work/build" --target whisper-cli -j 2
mkdir -p "$work/kit/models"
install -m 755 "$work/build/bin/whisper-cli" "$work/kit/whisper-cli"
curl --fail --location --retry 3 --connect-timeout 20 --output "$work/kit/models/$model_name" "https://huggingface.co/ggerganov/whisper.cpp/resolve/$model_revision/$model_name"
printf '%s  %s\n' "$model_sha" "$work/kit/models/$model_name" | sha256sum -c -
cp "$work/src/LICENSE" "$work/kit/LICENSE-whisper.cpp"
# Keep the model's upstream card/licence information with the archive.
curl --fail --location --retry 3 --output "$work/kit/MODEL-CARD.md" "https://huggingface.co/ggerganov/whisper.cpp/raw/$model_revision/README.md"
printf 'source_commit=%s\nmodel_revision=%s\nmodel_sha256=%s\nplatform=linux-x86_64\n' "$source_commit" "$model_revision" "$model_sha" > "$work/kit/PROVENANCE.txt"
ldd "$work/kit/whisper-cli" > "$work/kit/ABI.txt" 2>&1 || true
# No club footage used. Synthetic fixture with known Russian words.
cp "$fixture" "$work/kit/SMOKE-RU.ogg"
ffmpeg -nostdin -v error -i "$fixture" -ar 16000 -ac 1 -c:a pcm_s16le "$work/speech.wav"
"$work/kit/whisper-cli" -m "$work/kit/models/$model_name" -f "$work/speech.wav" -l ru -t 2 -otxt -osrt -of "$work/smoke"
python3 - "$work/smoke.txt" "$work/smoke.srt" <<'PY'
import sys, pathlib
txt=pathlib.Path(sys.argv[1]).read_text(encoding="utf-8").lower()
srt=pathlib.Path(sys.argv[2]).read_text(encoding="utf-8")
if not all(word in txt for word in ("добрый вечер", "сегодня", "в клубе", "говорим", "проверка звука", "завершена")) or "-->" not in srt:
    raise SystemExit("Russian speech smoke test failed: "+txt)
print("Russian synthetic smoke test passed:", txt.strip())
PY
cp "$work/smoke.txt" "$work/kit/SMOKE-RU.txt"
cp "$work/smoke.srt" "$work/kit/SMOKE-RU.srt"
(cd "$work/kit" && sha256sum whisper-cli "models/$model_name" LICENSE-whisper.cpp MODEL-CARD.md PROVENANCE.txt ABI.txt SMOKE-RU.ogg SMOKE-RU.txt SMOKE-RU.srt > SHA256SUMS)
tar -C "$work/kit" -czf "$output" .
sha256sum "$output" > "$output.sha256"
echo "Built $output; verify ABI and actual user dialogue in target environment before claiming ready."
