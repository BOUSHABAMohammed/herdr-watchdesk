"""Stage the fixture only in a fresh watchdesk-dev home, never in the installer."""
import json
from pathlib import Path
import shutil
import sys


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def prototype(layout):
    def node(parent, name):
        return next(child for child in parent['children'] if child['id'] == name)

    work = node(layout, 'work')
    sheet = node(node(work, 'work-body'), 'sheet')
    panel = node(sheet, 'panel')
    changes = node(node(panel, 'panel-body'), 'changes')
    changes['content'] = {'mod': 'herdr-watchdesk-git'}
    main = node(sheet, 'main')
    sheet['children'][sheet['children'].index(main)] = {
        'id': 'review-stack', 'type': 'stack', 'active': 'main',
        'children': [main, {'id': 'review-preview', 'type': 'block',
                            'content': {'mod': 'herdr-watchdesk-git', 'props': {'preview': True}}}],
    }
    return layout


if __name__ == '__main__':
    home = Path(sys.argv[1]).resolve()
    home.mkdir(mode=0o700, exist_ok=False)
    app = home / '.cache/wd-dev/app'
    (app / 'layouts').mkdir(parents=True)
    shutil.copytree(ROOT / 'mods/herdr-watchdesk-git', app / 'mods/herdr-watchdesk-git')
    layout = prototype(json.loads((ROOT / 'layouts/herdr-watchdesk.json').read_text()))
    (app / 'layouts/watchdesk-probe.json').write_text(json.dumps(layout, indent=2))
    keys = json.loads((ROOT / 'keys.json').read_text())['layout:herdr-watchdesk']
    (app / 'keys.json').write_text(json.dumps({'layout:watchdesk-probe': keys}))
    (app / 'shared.json').write_text(json.dumps({'layout': 'watchdesk-probe', 'frame.welcomed': 'skipped'}))
