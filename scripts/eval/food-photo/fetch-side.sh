#!/bin/sh
# Downloads one side-angle frame per dish (first frame of camera B, else A, else D)
# from Nutrition5k's turntable videos into .data/side/<id>.jpg, sized the way the
# app sizes extra meal photos (~1478x831 for these 1920x1080 frames).
#   scripts/eval/food-photo/fetch-side.sh [dev|test]     (default: both)
# Needs ffmpeg on PATH, or FFMPEG=/path/to/ffmpeg.
set -e
cd "$(dirname "$0")"
FF=${FFMPEG:-ffmpeg}
mkdir -p .data/side .data/tmp
BASE=https://storage.googleapis.com/nutrition5k_dataset/nutrition5k_dataset/imagery/side_angles
for id in $(node -e "require('./dishes.json').filter(d => !process.argv[1] || d.split === process.argv[1]).forEach(d => console.log(d.id))" "$1"); do
  [ -f ".data/side/$id.jpg" ] && continue
  for cam in B A D; do
    if curl -sf -o .data/tmp/v.h264 "$BASE/$id/camera_$cam.h264"; then
      "$FF" -loglevel error -y -i .data/tmp/v.h264 -vf "select=eq(n\,0),scale=1478:-2" -frames:v 1 -q:v 3 ".data/side/$id.jpg" && break
    fi
  done
  [ -f ".data/side/$id.jpg" ] || echo "no side frame for $id"
done
rm -rf .data/tmp
echo "$(ls .data/side | wc -l | tr -d ' ') side frames in .data/side"
