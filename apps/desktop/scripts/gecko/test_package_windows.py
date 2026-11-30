"""No install/launch tests. Run: py -3.11 -B apps/desktop/scripts/gecko/test_package_windows.py -v"""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import BadZipFile, ZipFile

import package_windows as pkg


class Packaging(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix='zenith gecko fixture ')
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        self.source = self.work / 'source'
        self.source.mkdir()
        (self.source / '.zenith-release').write_text(pkg.REVISION)
        (self.source / 'mach').touch()
        self.obj = self.work / 'obj-zenith-win64'
        self.dist = self.obj / 'dist'
        (self.dist / 'bin').mkdir(parents=True)
        (self.obj / 'config.status').touch()
        (self.obj / '.mozconfig.json').write_text(json.dumps({
            'topobjdir': str(self.obj), 'topsrcdir': str(self.source), 'mozconfig': {
                'path': str(pkg.HERE / 'mozconfig.windows'), 'configure_args': []}}))
        self.job = self.dist / 'job'
        self.stage = self.job / 'payload'
        (self.stage / 'browser').mkdir(parents=True)
        self.bundle = self.work / 'bundle'
        self.bundle.mkdir()
        for name in pkg.REQUIRED:
            (self.stage / name).parent.mkdir(parents=True, exist_ok=True)
            (self.stage / name).write_bytes(b'fixture')
        (self.stage / 'application.ini').write_text(
            '[App]\nName=Zenith\nVendor=Zenith\nProfile=Zenith\nRemotingName=zenith\n')
        pe = b'MZ' + bytes(58) + (64).to_bytes(4, 'little') + b'PE\0\0\x64\x86'
        for name in ('zenith.exe', 'xul.dll'):
            (self.dist / 'bin' / name).write_bytes(pe)
            (self.stage / name).write_bytes(pe)
        (self.stage / 'dependentlibs.list').write_text('mozglue.dll\nxul.dll\n')
        with ZipFile(self.stage / 'omni.ja', 'w') as z:
            z.writestr('chrome.manifest', 'fixture')
        with ZipFile(self.stage / 'browser/omni.ja', 'w') as z:
            z.writestr(pkg.CHROME + 'browser.xhtml', '<script src="chrome://browser/content/zenith-shell.js"/>')
            z.writestr(pkg.CHROME + 'zenith-shell.js', b'fixture bundle')
        (self.bundle / 'zenith-shell.js').write_bytes(b'fixture bundle')

    def validate(self):
        return pkg.validate(self.stage, self.dist, self.bundle)

    def test_only_pinned_object_tree(self):
        self.assertEqual(pkg.source_inputs(self.work), (self.source, self.dist))
        (self.source / '.zenith-release').write_text('other')
        with self.assertRaisesRegex(ValueError, 'pinned'):
            pkg.source_inputs(self.work)
        (self.source / '.zenith-release').write_text(pkg.REVISION)
        (self.dist / 'bin/zenith.exe').unlink()
        (self.work / 'shell-runtime').mkdir()
        (self.work / 'shell-runtime/zen.exe').touch()
        with self.assertRaises(FileNotFoundError):
            pkg.source_inputs(self.work)

    def test_stage_command_never_builds_installer_or_reuses_stage(self):
        second = self.dist / 'other-job'
        second.mkdir()
        with patch.dict(os.environ, MOZ_WINDOWS_APP_SDK_DIR=str(self.work)), patch('subprocess.run') as run:
            self.assertEqual(pkg.stage_package(self.source, self.dist, second), second / 'payload')
        args, kwargs = run.call_args
        self.assertEqual(args[0][-3:], ['mach', 'build', 'stage-package'])
        self.assertTrue(kwargs['check'])
        self.assertEqual(kwargs['cwd'], self.source)
        self.assertEqual(kwargs['env']['MOZ_PKG_DIR'], 'other-job/payload')
        self.assertEqual(kwargs['env']['MOZ_PKG_FATAL_WARNINGS'], '1')

    def test_stage_package_reuses_local_sdk_without_bootstrap(self):
        key = 'MOZ_WINDOWS_APP_SDK_DIR'
        pinned = self.work / 'winappsdk-x64-2.5.1'
        explicit = self.work / 'custom sdk'
        explicit.mkdir()
        with (patch.object(pkg, 'WORK', self.work), patch.dict(os.environ),
              patch('subprocess.run') as run,
              patch('urllib.request.urlretrieve', side_effect=AssertionError('unexpected SDK download'))):
            os.environ.pop(key, None)
            with self.assertRaisesRegex(ValueError, 'Missing Windows App SDK'):
                pkg.stage_package(self.source, self.dist, self.job)
            run.assert_not_called()
            pinned.mkdir()
            for value, expected in [(None, pinned), ('', pinned), (str(explicit), explicit)]:
                with self.subTest(value=value):
                    if value is not None:
                        os.environ[key] = value
                    pkg.stage_package(self.source, self.dist, self.job)
                    self.assertEqual(run.call_args.kwargs['env'][key], str(expected))
            os.environ[key] = str(self.work / 'missing override')
            run.reset_mock()
            with self.assertRaisesRegex(ValueError, 'missing override'):
                pkg.stage_package(self.source, self.dist, self.job)
            run.assert_not_called()

    def test_rejects_nested_foreign_payloads_and_unsafe_names(self):
        for name in ('libCEF.dll', 'updater.exe', '.zenith-release', 'zen.exe', 'not-$INSTDIR',
                     'profile.PAK', 'runtime-manifest.json', 'prefs.js'):
            path = self.stage / 'browser' / name
            path.touch()
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.validate()
            path.unlink()

    def test_rejects_wrong_source_configuration_and_upstream_brand(self):
        config = self.obj / '.mozconfig.json'
        data = json.loads(config.read_text())
        data['topsrcdir'] = str(self.work / 'runtime')
        config.write_text(json.dumps(data))
        with self.assertRaisesRegex(ValueError, 'Configuration'):
            pkg.source_inputs(self.work)
        (self.stage / 'application.ini').write_text('[App]\nName=Zen\nProfile=zen\n')
        with self.assertRaisesRegex(ValueError, 'App/Name'):
            self.validate()

    def test_missing_stale_or_wrong_architecture(self):
        (self.stage / 'zenith.exe').write_bytes(b'bad')
        with self.assertRaisesRegex(ValueError, 'PE'):
            self.validate()
        path = self.stage / 'xul.dll'
        path.write_bytes(path.read_bytes()[:-2] + b'L\x01')
        (self.stage / 'zenith.exe').write_bytes((self.dist / 'bin/zenith.exe').read_bytes())
        with self.assertRaisesRegex(ValueError, 'x64'):
            self.validate()
        path.write_bytes((self.dist / 'bin/xul.dll').read_bytes() + b'stale')
        with self.assertRaisesRegex(ValueError, 'built xul'):
            self.validate()
        path.unlink()
        with self.assertRaisesRegex(ValueError, 'Missing staged'):
            self.validate()

    def test_rejects_incomplete_dependencies_and_stale_or_damaged_chrome(self):
        (self.stage / 'dependentlibs.list').write_text('xul.dll\nmissing.dll\n')
        with self.assertRaisesRegex(ValueError, 'dependentlibs'):
            self.validate()
        (self.stage / 'dependentlibs.list').write_text('xul.dll\n')
        (self.bundle / 'zenith-shell.js').write_bytes(b'different')
        with self.assertRaisesRegex(ValueError, 'chrome'):
            self.validate()
        (self.stage / 'omni.ja').write_bytes(b'broken')
        with self.assertRaises(BadZipFile):
            self.validate()

    def test_rejects_directory_redirection(self):
        link = self.stage / 'outside'
        if os.name == 'nt':
            subprocess.run(['cmd', '/d', '/c', 'mklink', '/J', str(link), str(self.bundle)],
                           check=True, capture_output=True)
        else:
            link.symlink_to(self.bundle, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'ordinary directory'):
            self.validate()

    def test_inventory_install_and_removal_agree(self):
        (self.stage / 'uninstall').mkdir()
        (self.stage / 'uninstall/helper.exe').touch()
        files = self.validate()
        self.assertNotIn('uninstall/helper.exe', files)
        self.assertEqual(files, sorted(files))
        pkg.write_lists(self.job, self.stage, files, '1.0.0')
        payload = (self.job / 'gecko-manifest.json').read_bytes()
        manifest = json.loads(payload)
        self.assertEqual(manifest['files'], {f: pkg.digest(self.stage / f) for f in files})
        self.assertEqual(manifest['sourceRevision'], pkg.REVISION)
        put = (self.job / 'put.nsh').read_text(encoding='utf-8-sig')
        remove = (self.job / 'remove.nsh').read_text(encoding='utf-8-sig')
        for f in files:
            self.assertIn(f'File "payload\\{Path(f)}"\n', put)
            self.assertIn(f'!insertmacro RemoveFile "$INSTDIR\\runtime\\{Path(f)}"\n', remove)
        self.assertNotIn('*', remove)
        self.assertNotIn('/r ', remove.lower())
        pkg.write_lists(self.job, self.stage, self.validate(), '1.0.0')
        self.assertEqual(payload, (self.job / 'gecko-manifest.json').read_bytes())

    def test_failed_packaging_does_not_replace_prior_output(self):
        out = self.work / 'installers'
        out.mkdir()
        version = json.loads((pkg.DESKTOP / 'package.json').read_text())['version']
        previous = out / f'ZenithGecko_{version}_x64-setup.exe'
        previous.write_bytes(b'good')
        with patch.object(pkg, 'WORK', self.work), patch.object(sys, 'argv', ['package_windows']), \
             patch.object(sys, 'platform', 'win32'), patch.object(pkg, 'find_compiler'), \
             patch.object(pkg, 'stage_package', side_effect=subprocess.CalledProcessError(2, 'mach')), \
             self.assertRaises(subprocess.CalledProcessError):
            pkg.main()
        self.assertEqual(list(out.iterdir()), [previous])
        self.assertEqual(previous.read_bytes(), b'good')
        self.assertFalse(list(self.dist.glob('zenith-pkg-*')))

    def test_install_uninstall_and_profile_contract(self):
        nsis = (pkg.HERE / 'gecko-installer.nsi').read_text()
        launcher = (pkg.HERE / 'gecko-launcher.nsi').read_text()
        paths = (pkg.HERE / 'gecko-paths.nsh').read_text()
        self.assertIn('RequestExecutionLevel user', nsis)
        self.assertIn('"$LOCALAPPDATA\\ZenithGecko"', paths)
        self.assertIn('"$LOCALAPPDATA\\ZenithGeckoProfile"', paths)
        self.assertIn('CreateDirectoryW', nsis)
        self.assertIn('PackageID', nsis.split('Section "Uninstall"')[1])
        self.assertNotRegex(nsis.lower(), r'hklm|taskkill|rmdir /r|execwait|\$\{profile\}|setregview 64')
        self.assertIn('-no-remote -profile "${PROFILE}"', launcher)
        self.assertNotIn('$CMDLINE', launcher)
        self.assertIn('StrCmp $1 "Zenith-Gecko-Profile-v1" 0 failed', launcher)

    @unittest.skipUnless(os.name == 'nt', 'Windows NSIS compile only')
    def test_makensis_fixture_without_installing(self):
        try:
            compiler = pkg.find_compiler(None)
        except ValueError as exc:
            self.skipTest(str(exc))
        setup = pkg.compile_installer(self.job, self.stage, self.validate(), '1.2.3-test.1', compiler)
        for path in (setup, self.job / 'ZenithGecko.exe'):
            with path.open('rb') as stream:
                self.assertEqual(stream.read(2), b'MZ')
        sevenzip = Path(os.environ.get('MOZILLABUILD', r'C:\mozilla-build')) / 'bin/7z.exe'
        if sevenzip.is_file():
            def extract(name):
                return subprocess.check_output([str(sevenzip), 'x', '-so', str(setup), name])
            self.assertEqual(extract('gecko-manifest.json'), (self.job / 'gecko-manifest.json').read_bytes())
            self.assertEqual(extract(r'runtime\browser\omni.ja'), (self.stage / 'browser/omni.ja').read_bytes())


if __name__ == '__main__':
    unittest.main()
