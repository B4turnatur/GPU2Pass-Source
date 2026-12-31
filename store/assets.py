# GPU2Pass. Copyright (C) 2026 Baturnatur <https://github.com/B4turnatur>
# SPDX-License-Identifier: GPL-3.0-only
# Additional terms under section 7, see ADDITIONAL-TERMS.md: the author has to stay credited
"""Icons and tiles for the Store package, drawn like icons/make-icon.ps1 (same shapes, same colours). Needs Pillow.
  python store/assets.py FOLDER"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw

FINE = 8  # drawn this much larger and then scaled down, for smooth edges


def gradient(n, top, bottom):
    g = Image.new("RGB", (1, n))
    for y in range(n):
        t = y / max(1, n - 1)
        g.putpixel((0, y), tuple(round(a + (b - a) * t) for a, b in zip(top, bottom)))
    return g.resize((n, n))


def icon(s):
    n = s * FINE
    u = n / 64
    image, mask = Image.new("RGBA", (n, n), (0, 0, 0, 0)), Image.new("L", (n, n), 0)
    ImageDraw.Draw(mask).rounded_rectangle((2 * u, 2 * u, 62 * u, 62 * u), 14 * u, fill=255)
    image.paste(gradient(n, (34, 38, 46), (13, 14, 17)), (0, 0), mask)
    mask = Image.new("L", (n, n), 0)
    for x in (13, 31):
        ImageDraw.Draw(mask).polygon([(a * u, b * u) for a, b in ((x, 17), (x + 8, 17), (x + 21, 32), (x + 8, 47), (x, 47), (x + 13, 32))], fill=255)
    image.paste(gradient(n, (182, 240, 92), (86, 200, 120)), (0, 0), mask)
    return image.resize((s, s), Image.LANCZOS)


def tile(w, h, share):
    image, s = Image.new("RGBA", (w, h), (0, 0, 0, 0)), round(min(w, h) * share)
    image.alpha_composite(icon(s), ((w - s) // 2, (h - s) // 2))
    return image


if __name__ == "__main__":
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    for name, w, h, share in (("StoreLogo", 50, 50, 1), ("Square44x44Logo", 44, 44, 1), ("Square71x71Logo", 71, 71, 0.7), ("Square150x150Logo", 150, 150, 0.6),
                              ("Square310x310Logo", 310, 310, 0.5), ("Wide310x150Logo", 310, 150, 0.6)):
        for k in (100, 125, 150, 200, 400):
            tile(round(w * k / 100), round(h * k / 100), share).save(out / f"{name}.scale-{k}.png", optimize=True)
    for s in (16, 20, 24, 32, 40, 48, 64, 256):  # task bar, Start menu, Explorer
        for form in ("", "_altform-unplated", "_altform-lightunplated"):
            icon(s).save(out / f"Square44x44Logo.targetsize-{s}{form}.png", optimize=True)
    print(f"{len(list(out.glob('*.png')))} pictures")
