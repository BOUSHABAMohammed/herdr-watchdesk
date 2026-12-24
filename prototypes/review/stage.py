"""Stage the distribution layout under a separate name in a fresh probe home."""
import json
from pathlib import Path
import shutil
import sys


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


if __name__ == '__main__':
    home = Path(sys.argv[1]).resolve()
    home.mkdir(mode=0o700, exist_ok=False)
    app = home / '.cache/wd-dev/app'
    (app / 'layouts').mkdir(parents=True)
    shutil.copytree(ROOT / 'mods/herdr-watchdesk-git', app / 'mods/herdr-watchdesk-git')
    shutil.copyfile(ROOT / 'layouts/herdr-watchdesk.json', app / 'layouts/watchdesk-probe.json')
    keys = json.loads((ROOT / 'keys.json').read_text())['layout:herdr-watchdesk']
    (app / 'keys.json').write_text(json.dumps({'layout:watchdesk-probe': keys}))
    (app / 'shared.json').write_text(json.dumps({'layout': 'watchdesk-probe', 'frame.welcomed': 'skipped'}))
