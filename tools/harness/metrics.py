#!/usr/bin/env python3
"""Image metrics for golden shots: OLED black level / haze, banding, clipping; contact sheets.

usage: python3 tools/harness/metrics.py shots/<iter> [--contact signature]
Writes shots/<iter>/metrics.json.
"""
import json
import os
import sys

import numpy as np
from PIL import Image


def box_blur(a, r):
    """Box blur of radius r via cumulative sums (edge-clamped), separable."""
    if r <= 0:
        return a
    pad = np.pad(a, ((r + 1, r), (r + 1, r)), mode="edge")
    c = np.cumsum(pad, axis=0)
    a1 = (c[2 * r + 1:, :] - c[:-2 * r - 1, :]) / (2 * r + 1)
    c = np.cumsum(a1, axis=1)
    a2 = (c[:, 2 * r + 1:] - c[:, :-2 * r - 1]) / (2 * r + 1)
    return a2


def gauss(a, sigma):
    # Three box passes approximate a Gaussian.
    r = max(1, int(round(sigma * 0.8)))
    return box_blur(box_blur(box_blur(a, r), r), r)


def black_metrics(rgb):
    L = rgb.max(axis=2)
    n = L.size
    hist = np.bincount(L.ravel(), minlength=256)
    dark = hist[:7]
    dark_frac = dark.sum() / n
    dark_mode = int(np.argmax(dark)) if dark.sum() > 0 else 0
    return {
        "zeroFrac": float(hist[0] / n),
        "p05": int(np.searchsorted(np.cumsum(hist), 0.05 * n)),
        "nearBlackFrac": float(hist[1:4].sum() / n),
        "darkFrac": float(dark_frac),
        "darkMode": dark_mode,
        "meanLevel": float(L.mean()),
    }


def banding_metrics(rgb):
    f = rgb.astype(np.float32)
    Y = f @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    S = gauss(Y, 3.0)
    gy, gx = np.gradient(S)
    g = np.hypot(gx, gy)
    resid = Y - S
    lstd = np.sqrt(gauss(resid * resid, 3.0))
    mask = (S > 1.0) & (S < 250.0) & (g > 0.03) & (g < 0.6) & (lstd < 1.5)
    # 3x3 flatness on all channels.
    c = rgb.astype(np.int16)
    flat = np.ones(rgb.shape[:2], dtype=bool)
    core = c[1:-1, 1:-1]
    fl = np.ones(core.shape[:2], dtype=bool)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dx == 0 and dy == 0:
                continue
            nb = c[1 + dy:c.shape[0] - 1 + dy, 1 + dx:c.shape[1] - 1 + dx]
            fl &= np.all(nb == core, axis=2)
    flat[:] = False
    flat[1:-1, 1:-1] = fl
    m = mask.sum()
    return {
        "area": float(m / mask.size),
        "score": float((flat & mask).sum() / m) if m > 0 else 0.0,
    }


def clip_metrics(rgb):
    L = rgb.max(axis=2)
    return {"clipFrac": float((L >= 255).mean()), "p999": float(np.percentile(L, 99.9))}


def analyse(path):
    img = np.asarray(Image.open(path).convert("RGB"))
    return {"black": black_metrics(img), "banding": banding_metrics(img), "clip": clip_metrics(img),
            "size": [int(img.shape[1]), int(img.shape[0])]}


def contact_sheet(files, out, cols=6, tw=320):
    ims = [Image.open(f).convert("RGB") for f in files]
    if not ims:
        return
    th = int(round(ims[0].height * tw / ims[0].width))
    rows = (len(ims) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * tw, rows * th), (0, 0, 0))
    for i, im in enumerate(ims):
        sheet.paste(im.resize((tw, th), Image.LANCZOS), ((i % cols) * tw, (i // cols) * th))
    sheet.save(out)


def main():
    d = sys.argv[1]
    contacts = []
    if "--contact" in sys.argv:
        contacts = sys.argv[sys.argv.index("--contact") + 1].split(",")
    stats = json.load(open(os.path.join(d, "stats.json")))
    out = {}
    for name, rec in stats["shots"].items():
        out[name] = []
        for s in rec["stills"]:
            m = analyse(os.path.join(d, s["file"]))
            m["file"] = s["file"]
            m["t"] = s["t"]
            out[name].append(m)
        if name in contacts or len(rec["stills"]) > 6:
            contact_sheet([os.path.join(d, s["file"]) for s in rec["stills"]], os.path.join(d, f"{name}-contact.png"))
    json.dump(out, open(os.path.join(d, "metrics.json"), "w"), indent=1)
    print(f"metrics: {sum(len(v) for v in out.values())} images -> {os.path.join(d, 'metrics.json')}")


if __name__ == "__main__":
    main()
