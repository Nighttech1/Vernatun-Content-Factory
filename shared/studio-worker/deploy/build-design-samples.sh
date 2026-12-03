#!/usr/bin/env bash
# Publish fixed typography swatches for the editor without serving the font binaries.
set -euo pipefail
fonts=$1
brand=$2
install -d -m 0755 "$fonts/samples"
temp=$(mktemp -d "$fonts/samples/.build.XXXXXXXX")
trap 'rm -rf -- "$temp"' EXIT
cd "$temp"
render() {
  ln -sfn -- "$2" sample-font
  ffmpeg -nostdin -hide_banner -loglevel error -f lavfi -i 'color=c=black@0.0:s=560x92,format=rgba' \
    -vf "drawtext=fontfile=sample-font:text='Вернатун':fontcolor=white:fontsize=72:x=2:y=(h-text_h)/2" \
    -frames:v 1 -threads 1 -y "$1.png"
  # Eight complete prefixes give the editor the actual glyph widths of each private font.
  local -a filters=()
  local prefix
  for prefix in В Ве Вер Верн Верна Вернат Вернату Вернатун; do
    filters+=("drawtext=fontfile=sample-font:text='$prefix':fontcolor=white:fontsize=72:x=2:y=72-ascent:enable='eq(n,${#filters[@]})'")
  done
  local IFS=,
  ffmpeg -nostdin -hide_banner -loglevel error -f lavfi -i 'color=c=black@0.0:s=560x92:r=8:d=1,format=rgba' \
    -vf "${filters[*]},tile=1x8" -frames:v 1 -threads 1 -y "$1-typewriter.png"
  chmod 0644 "$1-typewriter.png"
  mv -f -- "$1-typewriter.png" "../$1-typewriter.png"
  chmod 0644 "$1.png"
  mv -f -- "$1.png" "../$1.png"
}
render mv-weekend "$fonts/MV-WEEKEND.otf"
render aa-logotyper "$fonts/AA-Logotyper-Regular.otf"
render glanz "$brand/Glanz.otf"
render noto-serif "$brand/NotoSerifDisplay[wdth,wght].ttf"
