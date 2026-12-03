"""Patch the Historia: Rome add-on offered on the website (src/downloads/historia-rome-addon.mcaddon).

  python historia-tools/patch-addon.py [path/to/addon.mcaddon]

The behaviour pack comes from the Marketplace build, whose scripts/main.js keeps monsters out of the city on the
Marketplace map: a world.afterEvents.entitySpawn handler teleports any monster that spawns inside fixed "safe zone"
coordinates away and removes it. In other worlds those coordinates mean nothing, so the website add-on has that
handler commented out (the zone list and isInSafeZone stay, unused).
The behaviour pack also gets its own version, VERSION (header + data module): Minecraft skips importing a pack whose
UUID and version it already has, so the website add-on must not share a version with the Marketplace build or with
an older download. Use a number Marketplace updates won't reach (the team chose 1.0.300); raise it again for the
next website change, and set site.json historia.bpVersion to match. Its dependency on the resource pack is kept.
Every other file in the archive is copied unchanged (same names, order and dates). Safe to run again.
"""
import json
import os
import shutil
import sys
import tempfile
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
ADDON = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, '..', 'src', 'downloads', 'historia-rome-addon.mcaddon')
VERSION = [1, 0, 300]
MAIN = 'scripts/main.js'
MANIFEST = 'manifest.json'
START = 'world.afterEvents.entitySpawn.subscribe((event) => {'
MARK = '/* Disabled in the website add-on (historia-tools/patch-addon.py)'


def patch(js):
    if MARK in js:
        return None  # already done
    i = js.find(START)
    if i < 0:
        sys.exit(f'{MAIN}: the entitySpawn safe-zone handler was not found; nothing patched')
    if js.count(START) > 1:
        sys.exit(f'{MAIN}: more than one entitySpawn handler; patch it by hand')
    # end of the handler: the brace that closes its arrow function, then ");"
    depth, j = 0, js.index('{', i + len(START) - 1)
    while True:
        c = js[j]
        if c == '{':
            depth += 1
        elif c == '}':
            depth -= 1
            if depth == 0:
                break
        j += 1
    end = js.index(');', j) + 2
    block = js[i:end]
    if '*/' in block or 'safeZones' not in block:
        sys.exit(f'{MAIN}: the handler does not look as expected; patch it by hand')
    nl = '\r\n' if '\r\n' in block else '\n'
    note = (MARK + ': it keeps monsters from spawning inside the city on the' + nl +
            '   Marketplace map only (fixed coordinates), so it does not belong in other worlds.' + nl)
    return js[:i] + note + block + nl + '*/' + js[end:]


def bump(text):
    """BP manifest with header and data-module version set to VERSION (None if already so)."""
    m = json.loads(text)
    if m['header']['version'] == VERSION:
        return None
    m['header']['version'] = VERSION
    for mod in m.get('modules', []):
        if mod.get('type') == 'data':
            mod['version'] = VERSION
    nl = '\r\n' if '\r\n' in text else '\n'
    return json.dumps(m, indent=4).replace('\n', nl)


src = zipfile.ZipFile(ADDON)
bp = [n for n in src.namelist() if n.endswith('/' + MAIN) and 'BP' in n.split('/')[0]]
if len(bp) != 1:
    sys.exit(f'expected one behaviour pack {MAIN} in {ADDON}, found {bp}')
bp_dir = bp[0][:-len(MAIN)]
changes = {}
js = patch(src.read(bp_dir + MAIN).decode('utf8'))
if js is not None:
    changes[bp_dir + MAIN] = js
man = bump(src.read(bp_dir + MANIFEST).decode('utf8'))
if man is not None:
    changes[bp_dir + MANIFEST] = man
if not changes:
    print('already patched:', bp_dir)
    sys.exit()
fd, tmp = tempfile.mkstemp(suffix='.mcaddon', dir=os.path.dirname(os.path.abspath(ADDON)))
os.close(fd)
with zipfile.ZipFile(tmp, 'w') as out:
    for info in src.infolist():
        data = changes[info.filename].encode('utf8') if info.filename in changes else src.read(info.filename)
        out.writestr(info, data, compress_type=info.compress_type)
src.close()
shutil.move(tmp, ADDON)
print('patched', ', '.join(changes), 'in', os.path.normpath(ADDON), '| behaviour pack version', '.'.join(map(str, VERSION)))
