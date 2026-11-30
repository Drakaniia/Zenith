"""Package a completed `pnpm gecko:build` locally (Windows x64, NSIS 3, Python 3.11).

  python -B apps/desktop/scripts/gecko/package_windows.py [--makensis C:\\...\\makensis.exe]

Produces .gecko-work/installers/ZenithGecko_<desktop-version>_x64-setup.exe.
No build, download, signing, update feed, installation or profile access. Uninstall
before installing another build; the dedicated profile survives uninstall.
"""
import argparse
import configparser
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
from zipfile import ZipFile, BadZipFile

from release import ROOT, WORK, REVISION

HERE = Path(__file__).resolve().parent
DESKTOP = ROOT / 'apps/desktop'
REQUIRED = {'zenith.exe', 'xul.dll', 'mozglue.dll', 'nss3.dll', 'plugin-container.exe',
            'application.ini', 'platform.ini', 'dependentlibs.list', 'omni.ja', 'browser/omni.ja',
            'zenith.VisualElementsManifest.xml', 'browser/VisualElements/VisualElements_70.png',
            'browser/VisualElements/VisualElements_150.png'}
FORBIDDEN = {'.zenith-release', 'zen.exe', 'firefox.exe', 'libcef.dll', 'chrome_elf.dll',
             'runtime-manifest.json', 'icudtl.dat', 'updater.exe', 'maintenanceservice.exe',
             'maintenanceservice_installer.exe', 'profiles.ini', 'prefs.js', 'places.sqlite'}
# The upstream registry/uninstall helper and private-browser launcher are not our entry points.
OMIT = {'uninstall/helper.exe', 'private_browsing.exe'}
CHROME = 'chrome/browser/content/browser/'


def require(ok, why):
    if not ok:
        raise ValueError(why)


def plain(path, directory=False):
    info = path.lstat()
    require(not getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
            and (stat.S_ISDIR if directory else stat.S_ISREG)(info.st_mode),
            f'Expected an ordinary {"directory" if directory else "file"}: {path}')


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def amd64(path):
    with path.open('rb') as stream:
        header = stream.read(64)
        require(len(header) == 64 and header[:2] == b'MZ', f'Not a PE: {path}')
        stream.seek(int.from_bytes(header[60:64], 'little'))
        require(stream.read(6) == b'PE\0\0\x64\x86', f'Not a Windows x64 image: {path}')


def source_inputs(work):
    source = work / 'source'
    obj = work / 'obj-zenith-win64'
    dist = obj / 'dist'
    require((dist / 'bin').is_dir(), 'Missing Gecko build output: complete pnpm gecko:build first')
    for directory in (work, source, obj, dist, dist / 'bin'):
        plain(directory, directory=True)
    marker = source / '.zenith-release'
    plain(marker)
    require(marker.read_text().strip() == REVISION, 'Not the pinned Gecko source tree')
    for path in (source / 'mach', obj / 'config.status'):
        plain(path)
    config = obj / '.mozconfig.json'
    plain(config)
    data = json.loads(config.read_text(encoding='utf8'))
    require(Path(data['topobjdir']) == obj and Path(data['topsrcdir']) == source
            and Path(data['mozconfig']['path']) == HERE / 'mozconfig.windows'
            and '--enable-artifact-builds' not in data['mozconfig']['configure_args'],
            'Configuration does not identify the Zenith source build')
    for name in ('zenith.exe', 'xul.dll'):
        path = dist / 'bin' / name
        plain(path)
        amd64(path)
    require(not any((dist / 'bin').rglob('libcef.dll')), 'Unexpected CEF in build output')
    return source, dist


def stage_package(source, dist, job):
    # A new destination for every invocation: no stale stage and no recursive cleanup
    # of a user-supplied path. mach uses the same objdir/configuration as build.py.
    stage = job / 'payload'
    env = dict(os.environ, MOZCONFIG=str(HERE / 'mozconfig.windows'),
               MOZILLABUILD=os.environ.get('MOZILLABUILD', r'C:\mozilla-build'),
               MOZBUILD_STATE_PATH=str(WORK / 'mozbuild-state'),
               MOZ_PKG_DIR=stage.relative_to(dist).as_posix(), MOZ_PKG_FATAL_WARNINGS='1',
               PATH=str(WORK / 'host-tools/bin') + os.pathsep + os.environ['PATH'])
    # Reuse the SDK staged by build.py, never its download/bootstrap path.
    sdk = env.get('MOZ_WINDOWS_APP_SDK_DIR') or str(WORK / 'winappsdk-x64-2.5.1')
    require((source / sdk).is_dir(), f'Missing Windows App SDK directory: {sdk}; restore it before packaging')
    env['MOZ_WINDOWS_APP_SDK_DIR'] = sdk
    py = [sys.executable] if sys.version_info[:2] == (3, 11) else ['py', '-3.11']
    subprocess.run([*py, 'mach', 'build', 'stage-package'], cwd=source, env=env, check=True)
    return stage


def inventory(stage):
    files = []
    seen = set()

    def visit(folder):
        plain(folder, directory=True)
        for path in folder.iterdir():
            name = path.name
            rel = path.relative_to(stage).as_posix()
            require(re.fullmatch(r'[a-zA-Z0-9_+@. -]+', name) and not name.endswith(('.', ' '))
                    and not re.fullmatch(r'(?i:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?', name),
                    f'Unsafe Windows or NSIS name: {rel}')
            require(rel.lower() not in seen and name.lower() not in FORBIDDEN
                    and not name.lower().endswith(('.pak', '.pdb')), f'Unexpected payload: {rel}')
            seen.add(rel.lower())
            if path.is_dir():
                visit(path)
            else:
                plain(path)
                if rel.lower() not in OMIT:
                    files.append(rel)

    visit(stage)
    require(REQUIRED <= set(files), f'Missing staged files: {sorted(REQUIRED - set(files))}')
    return sorted(files)


def validate(stage, dist, bundle):
    files = inventory(stage)
    for name in ('zenith.exe', 'xul.dll'):
        amd64(stage / name)
        require(digest(stage / name) == digest(dist / 'bin' / name), f'Not the built {name}')
    app = configparser.ConfigParser(interpolation=None)
    app.read_string((stage / 'application.ini').read_text(encoding='utf8'))
    for key, value in {'Name': 'Zenith', 'Vendor': 'Zenith', 'Profile': 'Zenith', 'RemotingName': 'zenith'}.items():
        require(app.get('App', key, fallback=None) == value, f'Unexpected Gecko App/{key}')
    deps = (stage / 'dependentlibs.list').read_text().splitlines()
    require('xul.dll' in deps and all(dep in files for dep in deps), 'Incomplete dependentlibs.list')
    for name in ('omni.ja', 'browser/omni.ja'):
        with ZipFile(stage / name) as archive:
            require(archive.namelist() and archive.testzip() is None, f'Damaged {name}')
            if name == 'browser/omni.ja':
                markup = archive.read(CHROME + 'browser.xhtml')
                for asset in ('zenith-shell.js', 'zenith-shell.css'):
                    if asset.endswith('.css') and not (bundle / asset).exists():
                        require(CHROME + asset not in archive.namelist(), 'Stale chrome stylesheet')
                        continue
                    require(archive.namelist().count(CHROME + asset) == 1
                            and archive.read(CHROME + asset) == (bundle / asset).read_bytes()
                            and f'chrome://browser/content/{asset}'.encode() in markup,
                            f'Missing or stale Zenith chrome: {asset}')
    return files


def write_lists(job, stage, files, version):
    manifest = {'engine': 'gecko', 'sourceRevision': REVISION, 'version': version,
                'files': {f: digest(stage / f) for f in files}}
    (job / 'gecko-manifest.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf8')
    paths = [Path(f) for f in files]
    dirs = sorted({p for path in paths for p in path.parents}, key=lambda p: (len(p.parts), p))
    # Explicit files only, and only nonrecursive directory removals. No uninstaller
    # ever trusts a mutable on-disk manifest for deletion instructions.
    put, remove, guard = [], [], []
    for directory in dirs:
        dest = '$INSTDIR\\runtime' + (('\\' + str(directory)) if directory.parts else '')
        guard.append(f'!insertmacro SafePath "{dest}" DIR')
        put.append(f'SetOutPath "{dest}"')
        put.append('IfErrors install_failed')
        for path in (p for p in paths if p.parent == directory):
            put.append(f'File "payload\\{path}"')
            put.append('IfErrors install_failed')
            guard.append(f'!insertmacro SafePath "{dest}\\{path.name}" FILE')
            remove.append(f'!insertmacro RemoveFile "{dest}\\{path.name}"')
    for directory in reversed(dirs):
        dest = '$INSTDIR\\runtime' + (('\\' + str(directory)) if directory.parts else '')
        remove.append(f'RMDir "{dest}"')
    for name, lines in [('put', put), ('remove', remove), ('guard', guard)]:
        (job / f'{name}.nsh').write_text('\n'.join(lines) + '\n', encoding='utf-8-sig')


def compile_installer(job, stage, files, version, compiler):
    require(re.fullmatch(r'\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?', version, re.ASCII), 'Invalid app version')
    write_lists(job, stage, files, version)
    for name in ('gecko-paths.nsh', 'gecko-launcher.nsi', 'gecko-installer.nsi'):
        shutil.copyfile(HERE / name, job / name)
    identity = digest(job / 'gecko-manifest.json')
    for script, product in [('gecko-launcher', 'ZenithGecko.exe'), ('gecko-installer', 'ZenithGeckoSetup.exe')]:
        subprocess.run([str(compiler), '/V2', '/WX', '/NOCONFIG', f'/DVERSION={version}',
                        f'/DPACKAGE_ID={identity}', script + '.nsi'], cwd=job, check=True)
        path = job / product
        plain(path)
        require(path.stat().st_size > 0, f'Empty {product}')
    return job / 'ZenithGeckoSetup.exe'


def find_compiler(explicit: Path | None) -> Path:
    candidates: list[Path | str | None]
    if explicit:
        candidates = [explicit]
    else:
        candidates = [shutil.which('makensis.exe')]
        for key, sub in [('ProgramFiles(x86)', 'NSIS'), ('ProgramFiles', 'NSIS'), ('LOCALAPPDATA', 'tauri/NSIS')]:
            if os.environ.get(key):
                candidates.append(Path(os.environ[key]) / sub / 'makensis.exe')
    for path in candidates:
        if path and Path(path).is_file():
            return Path(path).resolve()
    raise ValueError('NSIS 3 not found; pass --makensis PATH')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--makensis', type=Path)
    args = parser.parse_args()
    require(sys.platform == 'win32', 'Windows x64 packaging only')
    source, dist = source_inputs(WORK)
    compiler = find_compiler(args.makensis)
    version = json.loads((DESKTOP / 'package.json').read_text())['version']
    with tempfile.TemporaryDirectory(prefix='zenith-pkg-', dir=dist) as tmp:
        job = Path(tmp)
        stage = stage_package(source, dist, job)
        files = validate(stage, dist, DESKTOP / 'dist-gecko')
        setup = compile_installer(job, stage, files, version, compiler)
        out = WORK / 'installers'
        out.mkdir(exist_ok=True)
        plain(out, directory=True)
        target = out / f'ZenithGecko_{version}_x64-setup.exe'
        setup.replace(target)
    print(f'{target}  SHA-256 {digest(target)}')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, BadZipFile, KeyError, configparser.Error, subprocess.CalledProcessError) as err:
        sys.exit(f'Gecko packaging failed: {err}')
