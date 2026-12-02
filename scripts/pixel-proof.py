#!/usr/bin/env python3
"""Pixel-level proof: face interior of results == original face pixels."""
import numpy as np
from PIL import Image

DIR = "/home/z/my-project/download/face-lock-test"
# face boxes (from detection, results are 1024x1024 like source)
FACES = {
    "left":  (116.6, 115.7, 349.1, 473.3),
    "mid":   (415.1, 177.9, 640.1, 517.1),
    "right": (711.8, 144.5, 958.0, 484.0),
}

def load(p):
    return np.asarray(Image.open(f"{DIR}/{p}").convert("RGB"), dtype=np.float32)

src = load("source-3people.png")
r1 = load("studio-result-1.png")
r2 = load("studio-result-2.png")

# reference: the UNLOCKED edit from the earlier manual test (faces changed)
edited = load("edited-no-lock.png")

for name, (x1, y1, x2, y2) in FACES.items():
    # face interior ellipse ~ bbox shrunk (approximation of the paste mask)
    bx1, by1 = int(x1 + 0.10 * (x2 - x1)), int(y1 + 0.28 * (y2 - y1))
    bx2, by2 = int(x2 - 0.10 * (x2 - x1)), int(y1 + 0.88 * (y2 - y1))
    s = src[by1:by2, bx1:bx2]
    for label, img in [("RESULT1", r1), ("RESULT2", r2), ("UNLOCKED-EDIT(reference)", edited)]:
        t = img[by1:by2, bx1:bx2]
        mad = float(np.abs(s - t).mean())          # mean absolute diff (0-255)
        print(f"{name:6s} vs {label:26s} MAD={mad:6.2f}")
    print()
