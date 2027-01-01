"""Build the single ES5 extension used by Lampa. No Node or network needed."""
import json
from pathlib import Path
from textwrap import indent

PARTS = ('main', 'library', 'calendar', 'season-marks', 'episodes', 'playback', 'files', 'downloads', 'sync', 'external',
         'vault', 'vault-menu', 'vault-grid')
STYLE = "/*VAULT_CSS*/''"


def assemble(directory):
    scripts = [(directory / (name + '.js')).read_text(encoding='utf-8') for name in PARTS]
    body = '\n'.join(scripts)
    if body.count(STYLE) != 1 or body.count('/*NAS_V2_CONFIG*/null') != 1:
        raise ValueError('Expected one style slot and one server configuration slot')
    styles = '\n'.join((directory / name).read_text(encoding='utf-8') for name in
                       ('styles.css', 'vault-menu.css', 'vault-grid.css', 'file-ui.css'))
    body = body.replace(STYLE, json.dumps(styles, ensure_ascii=False))
    return ("(function () {\n    'use strict';\n" + indent(body, '    ') +
            '    boot();\n})();\n')


if __name__ == '__main__':
    Path('plugin.js').write_text(assemble(Path('client')), encoding='utf-8')
