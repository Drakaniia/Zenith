"""Offline tests: py -3.11 -B apps/desktop/scripts/gecko/test_native_tools.py -v"""
from dataclasses import replace
import hashlib
import io
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import native_tools as nt
import package_windows


class Preparation(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='zenith tools ')
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name)
        self.tmp = self.work / 'temporary'
        self.headers = self.work / 'clang headers'
        self.tmp.mkdir()
        self.headers.mkdir()
        (self.headers / 'stddef.h').write_bytes(b'host clang header')
        self.deny_download = self.enterContext(patch.object(nt.urllib.request, 'urlretrieve',
                                                            side_effect=AssertionError('network forbidden')))

    def fixture(self, key, files):
        asset = getattr(nt, key)
        path = self.work / asset.name
        with tarfile.open(path, 'w:gz') as tar:
            for name, data in files.items():
                entry = tarfile.TarInfo(asset.root + '/' + name)
                entry.size = len(data)
                tar.addfile(entry, io.BytesIO(data))
        self.enterContext(patch.object(nt, key, replace(asset, sha256=hashlib.sha256(path.read_bytes()).hexdigest())))

    def inputs(self):
        self.fixture('SYSROOT', {'include/wasm32-wasi/stdio.h': b'header', 'lib/wasm32-wasi/libc.a': b'C'})
        self.fixture('RUNTIME', {nt.BUILTINS: b'builtins', 'other/lib.a': b'other'})
        self.fixture('WINDOWS', {'Cargo.toml': b'version', 'src/lib.rs': b'official'})

    def stage(self):
        nt.stage_inputs(self.work, self.tmp, self.headers, offline=True)

    def test_verified_inputs_are_reused_but_not_if_changed(self):
        self.inputs()
        self.stage()
        dest = self.work / 'native-tools'
        self.assertEqual((dest / 'wasi-resources/lib' / nt.BUILTINS).read_bytes(), b'builtins')
        self.assertFalse((dest / 'wasi-resources/lib/other').exists())
        self.assertEqual((dest / 'wasi-resources/include/stddef.h').read_bytes(), b'host clang header')
        with patch.object(nt, 'unpack', side_effect=AssertionError('should reuse')):
            self.stage()
            (dest / nt.WINDOWS.root / 'src/lib.rs').write_bytes(b'changed')
            with self.assertRaisesRegex(ValueError, 'stale native inputs'):
                self.stage()

    def test_bad_cached_hash_is_not_replaced_or_used(self):
        self.inputs()
        cached = self.work / nt.RUNTIME.name
        cached.write_bytes(b'corrupt')
        with self.assertRaisesRegex(ValueError, 'SHA-256'):
            self.stage()
        self.assertEqual(cached.read_bytes(), b'corrupt')
        self.assertFalse((self.work / 'native-tools').exists())

    def test_cargo_home_reads_exact_crate_not_source_checkout(self):
        self.inputs()
        cargo = self.work / 'cargo'
        cache = cargo / 'registry/cache/index.crates.io-fixture'
        cache.mkdir(parents=True)
        exact = cache / nt.WINDOWS.name
        (self.work / nt.WINDOWS.name).rename(exact)
        (cache / 'windows-0.62.1.crate').write_bytes(b'wrong version')
        arbitrary = self.work / 'arbitrary src'
        arbitrary.mkdir()
        with patch.dict(os.environ, CARGO_HOME=str(cargo), MOZ_WINDOWS_RS_DIR=str(arbitrary)):
            self.assertEqual(nt.archive(self.work, self.tmp, nt.WINDOWS, True), exact)
            self.stage()
            exact.unlink()
            with self.assertRaisesRegex(ValueError, 'Offline cache miss'):
                nt.archive(self.work, self.tmp, nt.WINDOWS, True)

    def test_download_only_published_after_verification(self):
        asset = nt.RUNTIME
        expected = replace(asset, sha256=hashlib.sha256(b'expected').hexdigest())
        for blob, success in [(b'bad', False), (b'expected', True)]:
            with patch.object(nt.urllib.request, 'urlretrieve', side_effect=lambda url, path: path.write_bytes(blob)) as get:
                if success:
                    result = nt.archive(self.work, self.tmp, expected, False)
                    self.assertEqual(result.read_bytes(), blob)
                else:
                    with self.assertRaisesRegex(ValueError, 'SHA-256'):
                        nt.archive(self.work, self.tmp, expected, False)
                    self.assertFalse((self.work / asset.name).exists())
                get.assert_called_once_with(asset.url, self.tmp / asset.name)

    def test_lock_refuses_concurrent_preparation(self):
        with nt.exclusive(self.work):
            with self.assertRaisesRegex(ValueError, 'Another preparation'), nt.exclusive(self.work):
                self.fail('admitted concurrent preparer')
        self.assertFalse((self.work / '.native-tools.lock').exists())

    def test_bad_tar_paths_and_links(self):
        asset = nt.WINDOWS
        archive = self.work / asset.name
        for name, kind in [('foreign/file', tarfile.REGTYPE), (asset.root + '/../escape', tarfile.REGTYPE),
                           (asset.root + '/C:escape', tarfile.REGTYPE), (asset.root + '/NUL', tarfile.REGTYPE),
                           (asset.root + '/link', tarfile.SYMTYPE), (asset.root + '/link', tarfile.LNKTYPE)]:
            with self.subTest(name=name, kind=kind):
                with tarfile.open(archive, 'w:gz') as tar:
                    info = tarfile.TarInfo(name)
                    info.type = kind
                    tar.addfile(info)
                with self.assertRaisesRegex(ValueError, 'Unsafe'):
                    nt.unpack(archive, asset, self.tmp)
        self.assertFalse(list(self.tmp.iterdir()))

    def test_only_verified_x64_sdk_copy_is_published(self):
        a, b = self.work / 'a.dll', self.work / 'b.dll'
        a.write_bytes(b'unsigned')
        b.write_bytes(b'signed sdk')
        target = self.work / 'mozbuild-state' / nt.DXC / 'dxcompiler.dll'
        with patch.object(nt, 'sdk_candidates', return_value=[a, b]), patch.object(nt, 'signed_sdk_dll', return_value=False):
            with self.assertRaisesRegex(ValueError, 'signed x64'):
                nt.stage_dxc(self.work, self.tmp)
            self.assertFalse(target.exists())
        with patch.object(nt, 'sdk_candidates', return_value=[a, b]), patch.object(nt, 'signed_sdk_dll', side_effect=[False, True]):
            nt.stage_dxc(self.work, self.tmp)
        self.assertEqual(target.read_bytes(), b.read_bytes())
        self.assertFalse(nt.signed_sdk_dll(a))

    def test_stage_package_reads_same_exports_in_fresh_shell(self):
        source = self.work / 'source'
        source.mkdir()
        with patch.dict(os.environ, MOZ_WINDOWS_APP_SDK_DIR=str(self.work)), patch.object(subprocess, 'run') as run:
            package_windows.stage_package(source, self.work, self.work / 'job')
        env = run.call_args.kwargs['env']
        self.assertEqual(Path(env['MOZBUILD_STATE_PATH']), nt.WORK / 'mozbuild-state')
        config = Path(env['MOZCONFIG'])
        bash = Path(env['MOZILLABUILD']) / 'msys2/usr/bin/bash.exe' if os.name == 'nt' else shutil.which('bash')
        if not bash or not Path(bash).is_file():
            self.skipTest('bash (MozillaBuild on Windows) not installed')
        base = source.as_posix() + '/../native-tools'
        script = ('ac_add_options() { :; }; mk_add_options() { :; }; source "$CONFIG" || exit; '
                  "bash -c 'printf \"%s\\n\" \"$WASI_SYSROOT\" \"$WASM_CC\" \"$WASM_CXX\" \"$MOZ_WINDOWS_RS_DIR\"'")
        lines = subprocess.check_output([str(bash), '-c', script], text=True, env={**env,
            'CONFIG': config.as_posix(), 'topsrcdir': source.as_posix(), 'MOZ_WINDOWS_RS_DIR': 'arbitrary checkout',
            'PATH': str(Path(bash).parent) + os.pathsep + env['PATH']}).splitlines()
        self.assertEqual(lines, [f'{base}/{nt.SYSROOT.root}', f'clang -resource-dir="{base}/wasi-resources"',
                                 f'clang++ -resource-dir="{base}/wasi-resources"', f'{base}/{nt.WINDOWS.root}'])
        self.assertNotIn('--without-wasm-sandboxed-libraries', config.read_text())

    @unittest.skipUnless(os.environ.get('ZENITH_TEST_CACHED_TOOLS') == '1', 'opt-in real offline cache test')
    def test_real_cached_tools_in_disposable_workdir(self):
        for a in (nt.RUNTIME, nt.SYSROOT):
            shutil.copyfile(nt.WORK / a.name, self.work / a.name)
        if (nt.WORK / nt.WINDOWS.name).is_file():
            shutil.copyfile(nt.WORK / nt.WINDOWS.name, self.work / nt.WINDOWS.name)
        nt.prepare(self.work, offline=True)
        self.assertTrue(nt.signed_sdk_dll(self.work / 'mozbuild-state' / nt.DXC / 'dxcompiler.dll'))
        self.assertTrue((self.work / 'native-tools' / nt.WINDOWS.root / 'src/lib.rs').is_file())


if __name__ == '__main__':
    unittest.main()
