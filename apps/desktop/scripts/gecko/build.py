"""Build the pinned Gecko sources as a Windows x64 development binary (no installer)."""
import os
from pathlib import Path
import subprocess
import sys

from native_tools import prepare as prepare_native_tools
from overlay import bundle, source_overlay
from release import WORK
from windows_sdk import stage as stage_windows_sdk


def build():
    if sys.platform != 'win32':
        raise SystemExit('This build configuration targets Windows x64 only.')
    tools = Path(os.environ.get('MOZILLABUILD', r'C:\mozilla-build'))
    if not (tools / 'start-shell.bat').is_file():
        raise SystemExit(f'MozillaBuild not found in {tools}. Install it or set MOZILLABUILD.')
    prepare_native_tools()
    source_overlay(bundle())
    src = WORK / 'source'
    env = {**os.environ, 'MOZCONFIG': str(Path(__file__).with_name('mozconfig.windows').resolve()),
           'MOZBUILD_STATE_PATH': str(WORK / 'mozbuild-state'), 'MOZILLABUILD': str(tools),
           'PATH': str(WORK / 'host-tools/bin') + os.pathsep + os.environ['PATH']}
    if not env.get('MOZ_WINDOWS_APP_SDK_DIR'):
        env['MOZ_WINDOWS_APP_SDK_DIR'] = str(stage_windows_sdk())
    py = [sys.executable] if sys.version_info[:2] == (3, 11) else ['py', '-3.11']
    jobs = os.environ.get('ZENITH_BUILD_JOBS', '2')
    if not jobs.isdecimal() or int(jobs) < 1:
        raise SystemExit('ZENITH_BUILD_JOBS must be a positive integer.')
    subprocess.run([*py, 'mach', 'build', f'-j{jobs}'], check=True, cwd=src, env=env)
    binary = WORK / 'obj-zenith-win64/dist/bin/zenith.exe'
    if not binary.is_file() or not (binary.parent / 'xul.dll').is_file():
        raise SystemExit('Build ended without the expected Zenith/Gecko output.')
    if any(binary.parent.rglob('libcef.dll')):
        raise SystemExit('Unexpected CEF payload in Gecko build output.')
    print(f'Built Gecko development browser: {binary}')


if __name__ == '__main__':
    build()
