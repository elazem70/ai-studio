#!/usr/bin/env python3
"""Side-by-side comparison strip: source | edited | restored + zoom on faces."""
import sys
from PIL import Image, ImageDraw

DIR = "/home/z/my-project/download/face-lock-test"
labels = [("source-3people.png", "SOURCE"), ("edited-no-lock.png", "EDITED (faces changed)"), ("restored.png", "RESTORED (faces locked)")]

imgs = [Image.open(f"{DIR}/{f}").convert("RGB") for f, _ in labels]
W = 1024
strip = Image.new("RGB", (W, W // 3 * len(imgs) + 40 * len(imgs)), "white")
y = 0
d = ImageDraw.Draw(strip)
for (f, label), im in zip(labels, imgs):
    im = im.resize((W, W // 3 * 1 * im.height // im.width)) if False else im
    im = im.resize((W, int(im.height * W / im.width)))
    d.text((10, y + 10), label, fill="black")
    strip.paste(im, (0, y + 35))
    y += im.height + 40
strip.save(f"{DIR}/compare-strip.png")
print("saved compare-strip.png", strip.size)
