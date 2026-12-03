#!/usr/bin/env python3
"""Archive a kept iteration's stills as JPEG (committed), since full PNGs stay local.

    python3 tools/harness/archive.py shots/004 [--width 1280] [--quality 84]
Writes shots/<iter>/jpg/<name>.jpg for every still and the contact sheet (not pop-audit frames).
"""
import os, sys
from PIL import Image

def main():
    a = sys.argv[1:]
    d = a[0]
    width = int(a[a.index('--width') + 1]) if '--width' in a else 1280
    q = int(a[a.index('--quality') + 1]) if '--quality' in a else 84
    out = os.path.join(d, 'jpg')
    os.makedirs(out, exist_ok=True)
    n = 0
    for f in sorted(os.listdir(d)):
        if not f.endswith('.png') or '-pop' in f:
            continue
        im = Image.open(os.path.join(d, f)).convert('RGB')
        if im.width > width:
            im = im.resize((width, round(im.height * width / im.width)), Image.LANCZOS)
        im.save(os.path.join(out, f[:-4] + '.jpg'), quality=q, optimize=True, progressive=True, subsampling=0)
        n += 1
    print(f'archived {n} stills to {out}')

if __name__ == '__main__':
    main()
