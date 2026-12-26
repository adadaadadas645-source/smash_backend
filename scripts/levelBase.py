#!/usr/bin/env python3
"""Writes src/smashfestival/levelBaseData.ts from the game's Assets/BoomSmash/Resources folder:
python3 scripts/levelBase.py /path/to/smashfestival/Assets/BoomSmash/Resources
Only when the game's own level files, Spread.txt or ObjectMap.json change in a new version."""
import base64, gzip, json, os, sys

res = sys.argv[1]
def clean(x):
    if isinstance(x, float) and x.is_integer(): return int(x)
    if isinstance(x, float): return round(x, 5)
    if isinstance(x, list): return [clean(i) for i in x]
    if isinstance(x, dict): return {k: clean(v) for k, v in x.items()}
    return x
files = [clean(json.load(open(os.path.join(res, 'Levels', f'Level{n}.json')))) for n in range(1, 1001)]
spread = {}
for line in open(os.path.join(res, 'Levels', 'Spread.txt')):
    f = line.strip().split(',')
    if len(f) >= 3 and f[0].isdigit(): spread[f[0]] = line.strip()
om = sorted({(e['type'], e['x'], e['y'], e['z']) for e in json.load(open(os.path.join(res, 'ObjectMap.json')))['items']})
loop = json.load(open(os.path.join(res, 'Levels', 'metadata.json')))['loopList']
blob = json.dumps({'files': files, 'spread': spread, 'objectMap': om, 'loopList': loop}, separators=(',', ':')).encode()
b = base64.b64encode(gzip.compress(blob, 9)).decode()
out = os.path.join(os.path.dirname(__file__), '..', 'src', 'smashfestival', 'levelBaseData.ts')
open(out, 'w').write(
    "/** The game's own 1000 level files, Spread.txt, the pieces it has a model for (ObjectMap.json) and the loop past 1000, as in\n"
    " * version 1.10 (Assets/BoomSmash/Resources), gzipped JSON in base64: what the owner's level changes start from (levelBase.ts).\n"
    " * Made by scripts/levelBase.py from the game's folder; made again only if the game's own level files change. */\n"
    "export const LEVEL_BASE_GZ_B64 =\n  '" + b + "';\n")
print('written', out)
