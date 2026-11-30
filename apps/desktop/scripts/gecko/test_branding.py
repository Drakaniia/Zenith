"""Run with py -3.11 -B apps/desktop/scripts/gecko/test_branding.py after gecko:fetch."""
from pathlib import Path
import re
import shutil
import struct
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from xml.etree import ElementTree

import branding
import overlay
from release import WORK


class BrandingTests(unittest.TestCase):
    def setUp(self):
        pinned = WORK / 'source/browser'
        if not (pinned / 'moz.configure').is_file():
            self.skipTest('Requires the materialized, pinned Gecko source; never writes there')
        work = TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.work = Path(work.name)
        self.source = self.work / 'source'
        self.browser = self.source / 'browser'
        self.target = self.browser / 'branding/zenith'
        for name in ('moz.configure', 'app/module.ver', 'app/firefox.exe.manifest',
                     'installer/package-manifest.in', 'base/content/zen-assets.inc.xhtml',
                     'base/content/zen-assets.jar.inc.mn'):
            dest = self.browser / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(pinned / name, dest)
        shutil.copytree(pinned / 'branding/release', self.browser / 'branding/release')

    def test_source_overlay_twice(self):
        dist = self.work / 'dist'
        dist.mkdir()
        (dist / 'zenith-shell.js').write_text('// fixture', encoding='utf8')
        with patch.object(overlay, 'WORK', self.work), patch.object(overlay, 'DIST', dist), \
                patch.object(overlay, 'materialize') as materialize:
            overlay.source_overlay(overlay.bundle())
            first = {p: p.read_bytes() for p in self.source.rglob('*') if p.is_file()}
            stamps = {p: p.stat().st_mtime_ns for p in self.target.rglob('*') if p.is_file()}
            overlay.source_overlay(overlay.bundle())
            materialize.assert_called_with('source')
            self.assertEqual(first, {p: p.read_bytes() for p in self.source.rglob('*') if p.is_file()})
            self.assertTrue(all(stamp == p.stat().st_mtime_ns for p, stamp in stamps.items()))

        configure = (self.browser / 'moz.configure').read_text()
        for key in ('MOZ_APP_PROFILE', 'MOZ_APP_VENDOR'):
            self.assertEqual(configure.count(f'imply_option("{key}", "Zenith")'), 1)
        mozconfig = Path(overlay.__file__).with_name('mozconfig.windows').read_text()
        for flag in ('--with-app-name=zenith', '--with-app-basename=Zenith',
                     '--with-branding=browser/branding/zenith', 'MOZ_APP_REMOTINGNAME=zenith'):
            self.assertIn(flag, mozconfig)
        self.assertIn('MOZ_APP_DISPLAYNAME="Zenith"', (self.target / 'configure.sh').read_text())
        self.assertIn(b'WIN32_MODULE_COMPANYNAME=Zenith', (self.browser / 'app/module.ver').read_bytes())
        exe = ElementTree.parse(self.browser / 'app/zenith.exe.manifest')
        self.assertIsNotNone(exe.find('.//{*}assemblyIdentity[@name="Zenith"]'))
        self.assertIsNotNone(exe.find('.//{*}assemblyIdentity[@name="mozglue"]'))
        self.assertIn('@BINPATH@/@MOZ_APP_NAME@.VisualElementsManifest.xml',
                      (self.browser / 'installer/package-manifest.in').read_text())
        for name in ('zenith', 'private_browsing'):
            tile = ElementTree.parse(self.target / f'{name}.VisualElementsManifest.xml').find('VisualElements')
            for key in ('Square150x150Logo', 'Square70x70Logo'):
                self.assertTrue((self.target / tile.attrib[key].split('\\')[-1]).is_file())
        for line in (self.target / 'content/jar.mn').read_text().splitlines():
            if line.strip().startswith('content/branding/'):
                dest, *src = line.split()
                name = src[0][1:-1] if src else Path(dest).name
                self.assertTrue((self.target / 'content' / name).is_file(), line)
        for size in (16, 32, 48, 64, 128):
            data = (self.target / f'default{size}.png').read_bytes()
            self.assertEqual(struct.unpack_from('>II', data, 16), (size, size))
        self.assertEqual((self.target / 'firefox.ico').read_bytes(), (branding.ICONS / 'icon.ico').read_bytes())
        self.assertEqual((self.target / 'content/about-logo.svg').read_bytes(), branding.LOGO.read_bytes())
        en = self.target / 'locales/en-US'
        self.assertIn('brandFullName=Zenith', (en / 'brand.properties').read_text())
        self.assertRegex((en / 'brand.ftl').read_text(), re.compile(r'^-brand-full-name = Zenith$', re.M))

    def test_profile_drift_fails_before_writing(self):
        config = self.browser / 'moz.configure'
        config.write_bytes(config.read_bytes() + b'\nimply_option("MOZ_APP_PROFILE", "zen")\n')
        with self.assertRaisesRegex(ValueError, 'profile override'):
            branding.apply_branding(self.source)
        self.assertFalse(self.target.exists())
        self.assertFalse((self.browser / 'app/zenith.exe.manifest').exists())


if __name__ == '__main__':
    unittest.main()
