"""Cuts the pictures in .cache/ to portraits and puts them into the packs. After photos-wikipedia.mjs.

    pip install opencv-python-headless pillow
    python3 tools/crop.py            # portraits into every pack that has the player
    python3 tools/crop.py --sheets   # also contact sheets in .cache/sheets/, to look at every face

.cache/models/yunet.onnx is OpenCV's face finder (opencv_zoo, face_detection_yunet, MIT). It only finds where a face
is, not whose. crops.json corrects it by player id: {"x": 0.4} takes the face nearest to 40% of the width,
{"box": [left, top, width]} in parts of the width is a cut by hand, null leaves the picture out.
"""
import json
import sys
from datetime import date
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageOps

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / '.cache'
W, H = 512, 640
MAX_BYTES = 150_000
read = lambda p, other=None: json.loads(p.read_text()) if p.exists() else other


def faces(img):
    small = min(1.0, 1280 / max(img.size))
    a = cv2.cvtColor(np.asarray(img.resize((round(img.width * small), round(img.height * small)))), cv2.COLOR_RGB2BGR)
    net = cv2.FaceDetectorYN.create(str(CACHE / 'models/yunet.onnx'), '', (a.shape[1], a.shape[0]), 0.6)
    _, found = net.detect(a)
    return [tuple(v / small for v in f[:4]) + (float(f[14]),) for f in (found if found is not None else [])]


def cut(img, fix):
    """(left, top, width), a note, and how tall the face is in the source."""
    if fix and 'box' in fix:
        left, top, width = (v * img.width for v in fix['box'])
        return (left, top, width), '', None
    found = faces(img)
    if not found:
        return None, 'no face found', None
    if fix and 'x' in fix:
        f = min(found, key=lambda f: abs((f[0] + f[2] / 2) / img.width - fix['x']))
    else:
        f = max(found, key=lambda f: f[2] * f[3])
    # The face about 45% of the height, its middle a little above the centre.
    height = min(f[3] / 0.45, img.height, img.width / 0.8)
    width = height * 0.8
    left = f[0] + f[2] / 2 - width / 2
    top = f[1] + f[3] / 2 - height * 0.44
    rivals = [g for g in found if g is not f and g[2] * g[3] > 0.45 * f[2] * f[3]]
    return (left, top, width), f'{len(rivals) + 1} faces' if rivals and not (fix and 'x' in fix) else '', f[3]


def portrait(img, box):
    left, top, width = box
    height = width / 0.8
    left = min(max(left, 0), max(0, img.width - width))
    top = min(max(top, 0), max(0, img.height - height))
    return img.crop((round(left), round(top), round(min(left + width, img.width)), round(min(top + height, img.height))))


def main():
    found = read(CACHE / 'found.json', {})
    fixes = read(ROOT / 'tools/crops.json', {})
    made, notes = {}, {}
    out = CACHE / 'portraits'
    out.mkdir(exist_ok=True)
    for file in sorted(CACHE.glob('*.img')):
        who = file.stem
        fix = fixes.get(who)
        if who in fixes and fix is None:
            notes[who] = 'left out by hand'
            continue
        img = ImageOps.exif_transpose(Image.open(file)).convert('RGB')
        box, note, tall = cut(img, fix)
        if box is None:
            notes[who] = note
            continue
        if tall is not None and tall < 60:
            notes[who] = f'face only {tall:.0f} pixels tall'
            continue
        if note:
            notes[who] = note
        p = portrait(img, box)
        w = min(W, p.width)
        p = p.resize((w, round(w * p.height / p.width)), Image.LANCZOS)
        for q in (84, 74, 60, 45):
            p.save(out / f'{who}.webp', quality=q, method=6)
            if (out / f'{who}.webp').stat().st_size <= MAX_BYTES:
                break
        made[who] = p
    for d in sorted((ROOT / 'packs').iterdir()):
        pack, src = read(d / 'pack.json'), {}
        n = 0
        for p in pack['players']:
            got = found.get(p['id'], {})
            if p['id'] in made and got.get('credit'):
                (d / 'photos').mkdir(exist_ok=True)
                (d / 'photos' / f"{p['id']}.webp").write_bytes((out / f"{p['id']}.webp").read_bytes())
                p['photo'], p['photoCredit'] = f"photos/{p['id']}.webp", got['credit']
                src[p['id']] = {k: got[k] for k in ('page', 'author', 'licence')}
                n += 1
            elif p['id'] in fixes and fixes[p['id']] is None:
                p.pop('photo', None), p.pop('photoCredit', None)
                (d / 'photos' / f"{p['id']}.webp").unlink(missing_ok=True)
        if n:
            pack['updated'] = date.today().isoformat()
            (d / 'pack.json').write_text(json.dumps(pack, indent=2, ensure_ascii=False) + '\n')
            (d / 'photo-sources.json').write_text(json.dumps(src, indent=2, ensure_ascii=False) + '\n')
        print(f"{d.name}: {n} of {len(pack['players'])} players have a photo")
    for who, note in notes.items():
        print(f'  {who}: {note}')
    if '--sheets' in sys.argv:
        sheets = CACHE / 'sheets'
        sheets.mkdir(exist_ok=True)
        for old in sheets.glob('*.png'):
            old.unlink()
        ids = sorted(made)
        for s in range(0, len(ids), 40):
            sheet = Image.new('RGB', (10 * 150, 4 * 210), 'white')
            draw = ImageDraw.Draw(sheet)
            for i, who in enumerate(ids[s:s + 40]):
                x, y = i % 10 * 150, i // 10 * 210
                sheet.paste(made[who].resize((148, 185)), (x, y))
                draw.text((x + 2, y + 188), who[:24], fill='black')
            sheet.save(sheets / f'{s // 40 + 1:02}.png')


main()
