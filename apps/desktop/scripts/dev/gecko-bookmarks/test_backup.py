"""Offline contract and safety tests. These do NOT start Gecko or test persistence."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import MagicMock, patch

from backup import project
from run import HERE, browser, configure, test_binary as select_binary


def fixture():
    return json.loads((HERE / 'fixture.json').read_text(encoding='utf-8'))


class SyntheticBackup(unittest.TestCase):
    def test_projection(self):
        roots, losses = project(fixture())
        group, last = roots['toolbar']
        self.assertEqual(group['title'], '資料 & design')
        top, separator, nested = group['children']
        self.assertEqual([top['kind'], separator['kind'], nested['kind']], ['bookmark', 'separator', 'folder'])
        self.assertEqual(top['tags'], ['design', '日本語'])
        self.assertEqual(top['keyword'], 'zfixture')
        self.assertEqual(top['modified'], 1700000001203)
        self.assertEqual(nested['children'][0]['url'], roots['menu'][1]['url'])
        self.assertEqual(roots['menu'][0]['children'], [])
        self.assertEqual(roots['other'][0]['title'], '')
        self.assertEqual(last['title'], 'A')
        self.assertEqual(losses, [{'path': 'toolbar/0', 'field': 'spaces', 'assignments': 1},
                                  {'path': 'toolbar/0/0', 'field': 'spaces', 'assignments': 2}])

    def test_refuse_unsupported_or_ambiguous_input(self):
        for change in ({'url': 'file:///C:/x'}, {'url': 'https://user@zenith.invalid/x'},
                       {'url': 'https://example.org/x'}, {'modified': 0}, {'kind': 'unknown'},
                       {'annotation': 'unknown'}, {'children': [{}]}, {'tags': 'not an array'}):
            with self.subTest(change=change):
                backup = fixture()
                backup['roots']['other'][0].update(change)
                with self.assertRaises(ValueError):
                    project(backup)
        backup = fixture()
        backup['roots']['menu'][1]['tags'] = ['different-on-the-same-url']
        with self.assertRaisesRegex(ValueError, 'URL-scoped'):
            project(backup)
        backup = fixture()
        backup['version'] = 2
        with self.assertRaisesRegex(ValueError, 'v1'):
            project(backup)


class DisposableHarness(unittest.TestCase):
    @contextmanager
    def session(self):
        with tempfile.TemporaryDirectory() as tmp:
            profile = Path(tmp).resolve() / 'profile'
            profile.mkdir()
            exe = profile.parent / 'zen.exe'
            launcher = MagicMock(pid=17)
            launcher.poll.return_value = None
            child = MagicMock(pid=19)
            child.exe.return_value = str(exe)
            parent = MagicMock(pid=17)
            parent.children.return_value = [child]
            psutil = MagicMock()
            psutil.Process.side_effect = lambda pid: {17: parent, 19: child}[pid]
            psutil.wait_procs.return_value = ([], [])
            driver = MagicMock()
            client = driver.Marionette.return_value
            client.start_session.return_value = {'moz:processID': 19, 'moz:profile': str(profile)}
            client._request_in_app_shutdown.side_effect = RuntimeError('session is gone')

            def spawn(*args, **kwargs):
                (profile / 'MarionetteActivePort').write_text('12345', encoding='ascii')
                return launcher

            with patch.dict(sys.modules, {'psutil': psutil, 'marionette_driver.marionette': driver}), \
                    patch('run.subprocess.Popen', side_effect=spawn) as popen:
                yield exe, profile, client, launcher, child, popen

    def test_failed_phase_does_not_request_shutdown_or_lose_its_error(self):
        with self.session() as (exe, profile, client, launcher, child, _):
            client.client.close.side_effect = OSError('connection already closed')
            with self.assertRaisesRegex(TimeoutError, 'seed did not reply') as error:
                with browser(exe, profile, {}) as connected:
                    self.assertIs(connected, client)
                    raise TimeoutError('seed did not reply')
            self.assertIn('connection already closed', str(error.exception.__notes__))
            client._request_in_app_shutdown.assert_not_called()
            child.kill.assert_called_once()
            launcher.kill.assert_called_once()

    def test_foreign_profile_pid_or_executable_never_gets_chrome_context(self):
        for mismatch in ('profile', 'pid', 'exe'):
            with self.subTest(mismatch=mismatch), self.session() as (exe, profile, client, _, child, _):
                caps = client.start_session.return_value
                if mismatch == 'profile':
                    caps['moz:profile'] = str(profile.parent / 'other')
                elif mismatch == 'pid':
                    caps['moz:processID'] = 23
                else:
                    child.exe.return_value = str(exe.with_name('not-zen.exe'))
                with self.assertRaisesRegex(ValueError, 'foreign'):
                    with browser(exe, profile, {}):
                        self.fail('foreign browser accepted')
                client.set_context.assert_not_called()
                client._request_in_app_shutdown.assert_not_called()

    def test_stale_port_refused_before_launch(self):
        with self.session() as (exe, profile, client, _, _, popen):
            (profile / 'MarionetteActivePort').write_text('12345')
            with self.assertRaisesRegex(ValueError, 'stale port'):
                with browser(exe, profile, {}):
                    self.fail('stale port accepted')
            popen.assert_not_called()
            client.start_session.assert_not_called()

    def test_source_mode_never_accepts_the_release_binary_or_falls_back(self):
        with patch.dict(sys.modules, overlay=MagicMock()), patch.object(sys, 'path', sys.path.copy()):
            locate = sys.modules['overlay'].source_binary
            locate.return_value = HERE / 'runtime/zen.exe'
            with self.assertRaisesRegex(ValueError, 'not the source-only target'):
                select_binary(True)
            locate.side_effect = SystemExit('missing source output')
            with self.assertRaisesRegex(SystemExit, 'missing source output'):
                select_binary(True)

    def test_no_profile_or_input_override_even_with_opt_in(self):
        for args in ([], ['--test-disposable', '--profile', 'ignored'], ['--source-build'],
                     ['--test-disposable', '--source-build', '--binary', 'ignored']):
            result = subprocess.run([sys.executable, '-B', HERE / 'run.py', *args], capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(b'Refusing to run', result.stderr)

    def test_fresh_profile_only_and_child_environment_allowlist(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, TEST_SECRET='not-for-child'):
            base = Path(tmp)
            profile = base / 'profile'
            env = configure(base, profile, 'test-marker')
            self.assertNotIn('TEST_SECRET', env)
            self.assertEqual(env['MOZ_REMOTE_ALLOW_SYSTEM_ACCESS'], '1')
            existing = (profile / 'user.js').read_bytes()
            self.assertIn(b'user_pref("zenith.test.bookmarks.nonce", "test-marker");', existing)
            self.assertIn(b'user_pref("marionette.port", 0);', existing)
            with self.assertRaises(FileExistsError):
                configure(base, profile, 'different')
            self.assertEqual((profile / 'user.js').read_bytes(), existing)


if __name__ == '__main__':
    unittest.main()
