"""Apply the same browser-chrome overlay to a pinned source tree or dev runtime."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
from zipfile import ZipFile

from branding import apply_branding
from release import ROOT, WORK, REVISION, materialize

DESKTOP = ROOT / 'apps/desktop'
DIST = DESKTOP / 'dist-gecko'
ANCHOR = '<script type="text/javascript" src="chrome://browser/content/ZenPreloadedScripts.js"></script>'
SCRIPT = '<script src="chrome://browser/content/zenith-shell.js"></script>'
STYLE = '<link rel="stylesheet" href="chrome://browser/content/zenith-shell.css" />'
OMNI = Path('browser/omni.ja')
CHROME = 'chrome/browser/content/browser/'


def bundle():
    if not (DIST / 'zenith-shell.js').is_file():
        raise SystemExit('Build the Svelte browser controls with pnpm gecko:ui first.')
    names = ['zenith-shell.js']
    if (DIST / 'zenith-shell.css').exists():
        names.append('zenith-shell.css')
    return names


def inject(markup, names):
    if markup.count(ANCHOR) != 1:
        raise ValueError('Unexpected Zen startup markup; refusing to patch')
    replacement = ANCHOR + '\n' + (STYLE + '\n' if 'zenith-shell.css' in names else '') + SCRIPT
    if SCRIPT in markup:
        # Support rebuilding the bundle with or without a stylesheet.
        markup = markup.replace('\n' + STYLE, '').replace('\n' + SCRIPT, '')
    return markup.replace(ANCHOR, replacement)


def source_overlay(names):
    materialize('source')
    source = WORK / 'source'
    apply_branding(source)
    base = source / 'browser/base'
    include = base / 'content/zen-assets.inc.xhtml'
    manifest = base / 'content/zen-assets.jar.inc.mn'
    markup = inject(include.read_text(encoding='utf8'), names)
    lines = [line for line in manifest.read_text(encoding='utf8').splitlines()
             if not line.startswith('        content/browser/zenith-shell.')]
    for name in names:
        shutil.copyfile(DIST / name, base / 'content' / name)
        lines.append(f'        content/browser/{name} (content/{name})')
    manifest.write_text('\n'.join(lines) + '\n', encoding='utf8')
    include.write_text(markup, encoding='utf8')


def runtime_overlay(names):
    materialize('runtime')
    pristine = WORK / 'runtime'
    target = WORK / 'shell-runtime'
    if not target.exists():
        with tempfile.TemporaryDirectory(dir=WORK) as staging:
            copy = Path(staging) / 'tree'
            shutil.copytree(pristine, copy)
            policies = copy / 'distribution/policies.json'
            policies.parent.mkdir(exist_ok=True)
            data = json.loads(policies.read_text()) if policies.exists() else {'policies': {}}
            data['policies']['DisableAppUpdate'] = True
            policies.write_text(json.dumps(data), encoding='utf8')
            copy.rename(target)
    if (target / '.zenith-release').read_text().strip() != REVISION:
        raise ValueError('Not the isolated Zenith test runtime')
    # Always start from upstream, never an installed copy. Replace the JAR only
    # after it closes successfully; no second browser.xhtml or stale shell entries.
    with tempfile.TemporaryDirectory(dir=WORK) as staging:
        out = Path(staging) / 'omni.ja'
        with ZipFile(pristine / OMNI) as src, ZipFile(out, 'w') as dst:
            for info in src.infolist():
                data = src.read(info)
                if info.filename == CHROME + 'browser.xhtml':
                    data = inject(data.decode('utf8'), names).encode('utf8')
                dst.writestr(info, data)
            for name in names:
                dst.write(DIST / name, CHROME + name)
        out.replace(target / OMNI)
    return target / 'zen.exe'


def source_binary():
    from package_windows import source_inputs
    try:
        _, dist = source_inputs(WORK)
    except (OSError, ValueError) as exc:
        raise SystemExit(f'Expected a CEF-free, source-built zenith.exe. Run pnpm gecko:build first. ({exc})') from exc
    return dist / 'bin/zenith.exe'


def dev_launch(binary, profile_name='shell-profile'):
    # Persistent *development* profile, distinct from Zen and Zenith installations.
    profile = WORK / profile_name
    marker = profile / '.zenith-dev-profile'
    if not profile.exists():
        profile.mkdir(); marker.write_text(REVISION)
        (profile / 'user.js').write_text('user_pref("zen.welcome-screen.seen", true);\n'
                                         'user_pref("browser.startup.page", 3);\n'
                                         'user_pref("browser.shell.checkDefaultBrowser", false);\n')
    elif not marker.is_file() or marker.read_text() != REVISION:
        raise ValueError('Refusing to use an existing non-development profile')
    subprocess.run([str(binary), '-no-remote', '-profile', str(profile), '-purgecaches'], check=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('target', choices=('source', 'runtime', 'launch', 'launch-source'))
    kind = parser.parse_args().target
    if kind == 'launch-source':
        dev_launch(source_binary(), 'source-shell-profile')
    elif kind == 'source':
        source_overlay(bundle())
    else:
        binary = runtime_overlay(bundle())
        if kind == 'launch':
            dev_launch(binary)
        else:
            print(binary)
