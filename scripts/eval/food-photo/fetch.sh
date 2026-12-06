#!/bin/sh
# Downloads the overhead photo for every dish in dishes.json and converts it to
# JPEG (the type the app sends). Needs macOS `sips` or ImageMagick `magick`.
set -e
cd "$(dirname "$0")"
mkdir -p .data/img
BASE=https://storage.googleapis.com/nutrition5k_dataset/nutrition5k_dataset/imagery/realsense_overhead
for id in $(node -e "require('./dishes.json').forEach(d => console.log(d.id))"); do
  [ -f ".data/img/$id.jpg" ] && continue
  curl -sf -o ".data/img/$id.png" "$BASE/$id/rgb.png"
  if command -v sips >/dev/null; then sips -s format jpeg -s formatOptions 85 ".data/img/$id.png" --out ".data/img/$id.jpg" >/dev/null
  else magick ".data/img/$id.png" -quality 85 ".data/img/$id.jpg"; fi
  rm ".data/img/$id.png"
done
echo "$(ls .data/img | wc -l | tr -d ' ') images in .data/img"
