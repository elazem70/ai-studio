#!/bin/bash
# Simulate postProcessSmartVideo end-to-end with a synthetic base clip,
# using the EXACT ffmpeg command chains from smart-generation.ts.
set -e
cd /tmp
R=/home/z/my-project/data/results
BASE=$R/sim-base.mp4
rm -f "$BASE" "$R"/sim-tts.wav "$R"/smart-video-tmp-sim.mp4 "$R"/smart-video-final-sim.mp4

# synthetic "CogVideoX" base clip: 4s, 768x1344
ffmpeg -y -hide_banner -loglevel error -f lavfi -i "testsrc2=duration=4:size=768x1344:rate=24" -pix_fmt yuv420p "$BASE"

DUR=10; SPEED=0.5; RES=720; TMP="$R/smart-video-tmp-sim.mp4"

echo "== PASS 1a (normal + speed + scale) =="
ffmpeg -y -hide_banner -loglevel error -i "$BASE" \
  -vf "setpts=PTS/${SPEED},scale=-2:${RES}:flags=lanczos" \
  -map 0:v:0 -an -c:v libx264 -preset veryfast -crf 20 -pix_fmt yuv420p /tmp/sim-cycle.mp4

echo "== PASS 1b (loop to duration) =="
ffmpeg -y -hide_banner -loglevel error -stream_loop -1 -i /tmp/sim-cycle.mp4 \
  -t $DUR -c:v libx264 -preset veryfast -crf 20 -pix_fmt yuv420p "$TMP"

echo "== TTS wav (synthetic voice stand-in; real TTS = zai.audio.tts) =="
ffmpeg -y -hide_banner -loglevel error -f lavfi -i "sine=frequency=330:duration=3" -c:a pcm_s16le "$R/sim-tts.wav"

echo "== PASS 2 (voice loop + mux mp4/aac) =="
ffmpeg -y -hide_banner -loglevel error -i "$TMP" -i "$R/sim-tts.wav" \
  -filter_complex "[1:a]atempo=1.0[sp];[sp]aloop=loop=-1:size=2e9[vo];[vo]atrim=0:${DUR},afade=t=out:st=$(python3 -c "print(max(0,$DUR-0.8))"):d=0.8[aout]" \
  -map 0:v:0 -map "[aout]" \
  -c:v libx264 -preset veryfast -crf 20 -c:a aac -b:a 128k -movflags +faststart -t $DUR \
  "$R/smart-video-final-sim.mp4"

echo "== VERIFY =="
ffprobe -v error -show_entries format=duration -of csv=p=0 "$R/smart-video-final-sim.mp4"
ffprobe -v error -select_streams v -show_entries stream=width,height,codec_name -of csv=p=0 "$R/smart-video-final-sim.mp4"
ffprobe -v error -select_streams a -show_entries stream=codec_name -of csv=p=0 "$R/smart-video-final-sim.mp4"
ls -la "$R/smart-video-final-sim.mp4"
