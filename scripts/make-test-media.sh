#!/bin/sh
# Makes the media the end-to-end tests use. Needs ffmpeg.
set -eu
cd "$(dirname "$0")/.."
mkdir -p tests/media
cd tests/media
q="ffmpeg -hide_banner -loglevel error -y"
# Solid colours per second, a 440 Hz tone: easy to check by pixel and by ear.
$q -f lavfi -i "color=red:s=640x360:r=30:d=2" -f lavfi -i "color=lime:s=640x360:r=30:d=2" -f lavfi -i "color=blue:s=640x360:r=30:d=2" \
   -f lavfi -i "sine=440:d=6:r=48000" -filter_complex "[0][1][2]concat=n=3[v]" -map "[v]" -map 3:a \
   -c:v libx264 -pix_fmt yuv420p -g 30 -c:a aac -shortest rgb.mp4
# A moving test card with a frame counter burnt in by testsrc2.
$q -f lavfi -i "testsrc2=s=1280x720:r=25:d=8" -f lavfi -i "sine=880:d=8:r=44100" -c:v libx264 -pix_fmt yuv420p -c:a aac card.mp4
$q -f lavfi -i "testsrc2=s=640x360:r=30:d=4" -f lavfi -i "sine=220:d=4:r=48000" -c:v libvpx-vp9 -b:v 1M -c:a libopus card.webm
$q -f lavfi -i "sine=330:d=5:r=44100" -c:a libmp3lame tone.mp3
$q -f lavfi -i "sine=550:d=3:r=48000" -c:a pcm_s16le tone.wav
$q -f lavfi -i "gradients=s=800x600:d=1:c0=orange:c1=purple" -frames:v 1 picture.png
# Phone footage: stored lying down with a rotation flag.
$q -display_rotation 90 -i rgb.mp4 -c copy rotated.mp4
echo "not a video" > broken.mp4
