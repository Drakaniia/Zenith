"""Stage the Windows source build's branding from pinned Gecko and repository assets."""
from pathlib import Path
import struct

from release import ROOT

FILES = Path(__file__).with_name('branding')
ICONS = ROOT / 'apps/desktop/src-tauri/icons'
LOGO = ROOT / 'packages/brand/logo.svg'

# Keep Gecko's build/locale wiring and its distinct private-mode glyph. Don't
# inherit Zen's product strings, startup links, or the official stub installer.
FROM_RELEASE = (
    'content/moz.build', 'content/jar.mn', 'content/aboutDialog.css',
    'locales/moz.build', 'locales/jar.mn', 'content/document_pdf.svg',
    'content/about-logo-private.png', 'content/about-logo-private@2x.png',
    'pbmode.ico', 'document_pdf.ico', 'private_browsing.VisualElementsManifest.xml',
    'PrivateBrowsing_150.png', 'PrivateBrowsing_70.png',
    'wizHeader.bmp', 'wizHeaderRTL.bmp', 'wizWatermark.bmp',
)


def png_frame(ico: bytes, size: int) -> bytes:
    """Use the original PNG from Zenith's multi-resolution Windows icon."""
    reserved, kind, count = struct.unpack_from('<HHH', ico)
    if (reserved, kind) == (0, 1):
        for index in range(count):
            w, h, length, start = struct.unpack_from('<BB6xII', ico, 6 + index * 16)
            if (w or 256, h or 256) == (size, size):
                png = ico[start:start + length]
                if len(png) == length and png.startswith(b'\x89PNG\r\n\x1a\n'):
                    return png
    raise ValueError(f'Expected a {size}px PNG in {ICONS / "icon.ico"}')


def replace_once(path: Path, old: str, new: str) -> bytes:
    """Accept only the pinned input or our exact already-applied replacement."""
    data = path.read_bytes()
    newline = b'\r\n' if b'\r\n' in data else b'\n'
    before, after = (s.encode('ascii').replace(b'\n', newline) for s in (old, new))
    if data.count(after) == 1 and before not in data:
        return data
    if data.count(before) != 1 or after in data:
        raise ValueError(f'Unexpected pinned branding input: {path}')
    return data.replace(before, after)


def apply_branding(source: Path) -> None:
    browser = source / 'browser'
    release = browser / 'branding/release'
    target = browser / 'branding/zenith'
    # project_flag accepts imply_option only, not environment/mozconfig values.
    config = browser / 'moz.configure'

    changes = {config: replace_once(config, 'imply_option("MOZ_APP_VENDOR", "Mozilla")',
                                    'imply_option("MOZ_APP_VENDOR", "Zenith")\n'
                                    'imply_option("MOZ_APP_PROFILE", "Zenith")')}
    if changes[config].count(b'imply_option("MOZ_APP_PROFILE"') != 1:
        raise ValueError(f'Unexpected profile override: {config}')
    # create_rc.py loads <binary>.manifest. Keep the mozglue dependency, OS
    # compatibility and asInvoker settings when changing the executable name.
    changes[browser / 'app/zenith.exe.manifest'] = replace_once(
        browser / 'app/firefox.exe.manifest', 'name="Firefox"', 'name="Zenith"',
    )
    version = browser / 'app/module.ver'
    changes[version] = replace_once(version, 'WIN32_MODULE_COMPANYNAME=Mozilla Corporation',
                                    'WIN32_MODULE_COMPANYNAME=Zenith')
    manifest = browser / 'installer/package-manifest.in'
    changes[manifest] = replace_once(manifest, '@BINPATH@/firefox.VisualElementsManifest.xml',
                                     '@BINPATH@/@MOZ_APP_NAME@.VisualElementsManifest.xml')

    assets = {name: (release / name).read_bytes() for name in FROM_RELEASE}
    assets['zenith.VisualElementsManifest.xml'] = (release / 'firefox.VisualElementsManifest.xml').read_bytes()
    for name in ('moz.build', 'configure.sh', 'branding.nsi', 'content/about-wordmark.svg',
                 'pref/firefox-branding.js', 'locales/en-US/brand.dtd',
                 'locales/en-US/brand.properties', 'locales/en-US/brand.ftl'):
        assets[name] = (FILES / name).read_bytes()
    icon = (ICONS / 'icon.ico').read_bytes()
    for name in ('firefox', 'firefox64', 'document', 'newwindow', 'newtab'):
        assets[f'{name}.ico'] = icon
    for size in (16, 32, 48, 64):
        assets[f'default{size}.png'] = png_frame(icon, size)
    assets['default128.png'] = (ICONS / '128x128.png').read_bytes()
    assets['VisualElements_70.png'] = assets['default128.png']
    assets['VisualElements_150.png'] = (ICONS / '128x128@2x.png').read_bytes()
    assets['content/about.png'] = assets['content/about-logo.png'] = assets['VisualElements_150.png']
    assets['content/about-logo@2x.png'] = (ICONS / 'icon.png').read_bytes()
    assets['content/about-logo.svg'] = LOGO.read_bytes()
    assets['content/firefox-wordmark.svg'] = assets['content/about-wordmark.svg']
    changes.update({target / name: data for name, data in assets.items()})
    for path, data in changes.items():
        if not path.is_file() or path.read_bytes() != data:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
