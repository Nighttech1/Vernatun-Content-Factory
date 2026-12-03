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
  chmod 0644 "$1.png"
  mv -f -- "$1.png" "../$1.png"
}
render mv-weekend "$fonts/MV-WEEKEND.otf"
render aa-logotyper "$fonts/AA-Logotyper-Regular.otf"
render glanz "$brand/Glanz.otf"
render noto-serif "$brand/NotoSerifDisplay[wdth,wght].ttf"
