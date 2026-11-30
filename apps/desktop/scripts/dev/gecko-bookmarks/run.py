"""Windows only, pinned upstream or locally compiled binary. No caller-supplied paths, port or script.

From root: uv run --no-project --python 3.11 --with marionette-driver==3.8.0 python -B apps/desktop/scripts/dev/gecko-bookmarks/run.py --test-disposable
"""
import configparser
import copy
import json
import os
import secrets
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

from backup import ROOTS, project, require

HERE = Path(__file__).resolve().parent
WORK = HERE.parents[4] / '.gecko-work'
EXE = WORK / 'runtime' / 'zen.exe'
STAMP = '046d15f257de5cd1863173fe2b353692238efbe4'
BUILD = '20261129013403'
STARTUP_SECONDS = 120
SCRIPT_SECONDS = 120


def test_binary(source_build):
    if source_build:
        sys.path.insert(0, str(HERE.parents[1] / 'gecko'))
        from overlay import source_binary
        exe = source_binary()  # Checks pinned source, native objdir config, x64 images and absence of CEF.
        require(exe == WORK / 'obj-zenith-win64/dist/bin/zenith.exe', 'not the source-only target')
    else:
        exe = EXE
        require((exe.parent / '.zenith-release').read_text().strip() == STAMP, 'wrong release marker')
    require(os.name == 'nt' and exe.is_file() and exe.resolve() == exe, 'missing expected Windows runtime')
    ini = configparser.ConfigParser(interpolation=None)
    ini.read(exe.with_name('application.ini'), encoding='utf-8')
    app = ini['App']
    if source_build:
        require([app[k] for k in ('Name', 'Vendor', 'Profile', 'RemotingName')] ==
                ['Zenith', 'Zenith', 'Zenith', 'zenith'], 'wrong source application identity')
        require(len(app['BuildID']) == 14 and app['BuildID'].isascii() and app['BuildID'].isdigit(),
                'invalid source BuildID')
    else:
        require([app[k] for k in ('Name', 'Version', 'SourceStamp', 'BuildID')] ==
                ['Zen', '1.25b', STAMP, BUILD], 'wrong upstream runtime')
    require(ini['Gecko']['MaxVersion'] == '161.0', 'wrong Gecko platform')
    return exe, [app[k] for k in ('Name', 'Version', 'BuildID')]


def configure(base, profile, nonce):
    profile.mkdir()  # No exist_ok, never accept a pre-existing profile.
    prefs = {'zenith.test.bookmarks.nonce': nonce, 'marionette.port': 0,
             'browser.shell.checkDefaultBrowser': False, 'browser.startup.page': 0,
             'browser.startup.homepage': 'about:blank', 'browser.startup.firstrunSkipsHomepage': True,
             'app.update.auto': False, 'app.update.disabledForTesting': True,
             'toolkit.telemetry.reportingpolicy.firstRun': False, 'datareporting.policy.dataSubmissionEnabled': False,
             'signon.rememberSignons': False, 'network.proxy.type': 1,
             'network.proxy.http': '127.0.0.1', 'network.proxy.http_port': 1,
             'network.proxy.ssl': '127.0.0.1', 'network.proxy.ssl_port': 1}
    with (profile / 'user.js').open('x', encoding='utf-8') as f:
        for key, value in prefs.items():
            print(f'user_pref({json.dumps(key)}, {json.dumps(value)});', file=f)
    # Never inherit credentials, app/profile overrides, automation endpoints or restart flags.
    env = {k: os.environ[k] for k in ('SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PROGRAMFILES',
           'PROGRAMFILES(X86)', 'PROGRAMDATA', 'SYSTEMDRIVE') if k in os.environ}
    env['PATH'] = str(Path(env['SYSTEMROOT']) / 'System32')
    for name in ('USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP'):
        (base / name).mkdir()
        env[name] = str(base / name)
    env.update(TMP=env['TEMP'], HOME=env['USERPROFILE'], MOZ_CRASHREPORTER_DISABLE='1',
               MOZ_DISABLE_NONLOCAL_CONNECTIONS='1', MOZ_HEADLESS='1', MOZ_NO_REMOTE='1',
               MOZ_REMOTE_ALLOW_SYSTEM_ACCESS='1')  # Gecko 161: required for test-only chrome context.
    return env


@contextmanager
def preserve_failure(cleanup):
    primary = sys.exception()
    try:
        yield
    except Exception as exc:
        if primary is None:
            raise
        primary.add_note(f'{cleanup} also failed: {exc!r}')


@contextmanager
def disposable_root():
    tmp = tempfile.TemporaryDirectory(prefix='zenith-bookmarks-')
    try:
        yield Path(tmp.name).resolve()
    finally:
        with preserve_failure('removing disposable directory ' + tmp.name):
            tmp.cleanup()


@contextmanager
def browser(exe, profile, env):
    from marionette_driver.marionette import Marionette
    import psutil  # Mozilla driver's mozprocess dependency.
    active = profile / 'MarionetteActivePort'
    require(not active.exists(), 'stale port: refusing to connect')
    proc = subprocess.Popen([exe, '-no-remote', '-new-instance', '-profile', profile, '-headless',
                             '-wait-for-browser', '-marionette', 'about:blank'],
                            env=env, cwd=profile.parent, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    client = None
    children = []
    try:
        deadline = time.monotonic() + STARTUP_SECONDS
        while not active.is_file() or not active.stat().st_size:
            require(proc.poll() is None and time.monotonic() < deadline, 'Zen exited or did not publish port')
            time.sleep(0.1)
        port = int(active.read_text(encoding='ascii').strip())
        require(0 < port <= 65535, 'invalid private port')
        client = Marionette(host='127.0.0.1', port=port, socket_timeout=SCRIPT_SECONDS + 45)
        caps = client.start_session(timeout=STARTUP_SECONDS)
        require(Path(caps['moz:profile']).resolve() == profile and proc.poll() is None, 'foreign profile')
        launcher = psutil.Process(proc.pid)
        children = launcher.children(recursive=True)
        endpoint = next((p for p in [launcher, *children] if p.pid == caps['moz:processID']), None)
        require(endpoint is not None and Path(endpoint.exe()).resolve() == exe, 'foreign process')
        print(f'Owned session: launcher={proc.pid}, browser={endpoint.pid}', flush=True)
        client.set_context('chrome')  # Only in this owned test process + profile.
        client.timeout.script = SCRIPT_SECONDS  # No per-command timeout reset on a dead connection.
        yield client
        require(proc.poll() is None, 'Gecko exited before clean shutdown')
        details = client._request_in_app_shutdown()
        require(not details.get('forced') and proc.wait(timeout=STARTUP_SECONDS) == 0, 'unclean Gecko exit')
    finally:
        try:
            with preserve_failure('closing Marionette transport'):
                if client is not None and client.client is not None:
                    client.client.close()
        finally:
            with preserve_failure('reaping disposable process tree'):
                if proc.poll() is None:
                    children.extend(psutil.Process(proc.pid).children(recursive=True))
                    proc.kill()
                for child in set(children):
                    try:
                        child.kill()
                    except psutil.NoSuchProcess:
                        pass
                proc.wait(timeout=15)
                _, alive = psutil.wait_procs(set(children), timeout=15)
                require(not alive, 'owned Gecko children still running')


def without_guids(rows):
    result = []
    for row in rows:
        item = {key: val for key, val in row.items() if key != 'guid'}
        if 'children' in item:
            item['children'] = without_guids(item['children'])
        result.append(item)
    return result


def run(source_build):
    exe, identity = test_binary(source_build)
    print(f'Testing Places in {exe} (build {identity[-1]})', flush=True)
    fixture = json.loads((HERE / 'fixture.json').read_text(encoding='utf-8'))
    roots, losses = project(fixture)
    script = (HERE / 'places-fixture.js').read_text(encoding='utf-8')
    with disposable_root() as base:
        profile, nonce = base / 'profile', secrets.token_hex(24)
        env = configure(base, profile, nonce)

        def phase(client, action, tree=None):
            args = [action, str(profile), nonce, identity]
            if action == 'import':
                args.append(roots if tree is None else tree)
            print(f'Places: {action}', flush=True)
            start = time.monotonic()
            try:
                response = client.execute_script(script, script_args=args)  # Gecko awaits the returned Promise.
            except Exception as exc:
                exc.add_note(f'Places {action}, PID {client.process_id}, elapsed {time.monotonic() - start:.1f}s')
                raise
            require('value' in response, f"{action}: {response.get('error', 'no result')}")
            return response['value']

        with browser(exe, profile, env) as client:
            require(phase(client, 'ready') is True, 'Places toolbar unavailable')
            require(phase(client, 'seed') == 'seeded', 'missing sentinel')
            before = phase(client, 'read')
            require(before['toolbar'][-1]['url'] == 'https://sentinel.invalid/', 'missing baseline')
            # A conflict in the LAST root must not even append the first root's children.
            conflicting = copy.deepcopy(roots)
            conflicting['other'][0]['keyword'] = 'reservedfixture'
            try:
                phase(client, 'import', conflicting)
            except ValueError as exc:
                require(str(exc) == 'import: Error: Pre-existing bookmark URL or keyword', 'unexpected refusal')
            else:
                raise AssertionError('pre-existing keyword was not protected')
            require(phase(client, 'read') == before, 'conflict partially modified pre-existing data')
            require(phase(client, 'import') == 'imported', 'import rejected')
            after = phase(client, 'read')
            for root in ROOTS:
                n = len(before[root])
                require(after[root][:n] == before[root], f'{root}: existing data changed')
                require(without_guids(after[root][n:]) == roots[root], f'{root}: imported tree differs')
            require(phase(client, 'import') == 'already claimed' and phase(client, 'read') == after,
                    'duplicate import not rejected cleanly')
        print('PASS native Places: keyword conflict refused unchanged, exact append-only trees, duplicate refused', flush=True)
        with browser(exe, profile, env) as client:
            require(phase(client, 'read') == after, 'restart changed tree or GUIDs')
            require(phase(client, 'import') == 'already claimed' and phase(client, 'read') == after,
                    'restart lost duplicate protection')
    print('PASS native Places: cold restart, stable GUIDs, duplicate rejection, profile removed')
    print('Losses (no Places workspace field):', json.dumps(losses))


if __name__ == '__main__':
    if sys.argv[1:] not in (['--test-disposable'], ['--test-disposable', '--source-build']):
        raise SystemExit('Refusing to run: expected --test-disposable [--source-build]')
    run('--source-build' in sys.argv[1:])
