"""Materialize the pinned upstream release in .gecko-work; never install it."""
import argparse
import hashlib
import lzma

from pathlib import Path

import struct
import subprocess
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[4]
WORK = ROOT / '.gecko-work'
TAG = '1.25b'
REVISION = '046d15f257de5cd1863173fe2b353692238efbe4'
REPO = 'https://github.com/zen-browser/desktop'
ASSETS = {
    'windows.mar': 'f362482eed7ba6379e6f8ab5fe8a08749a5f57d47f7343e9e2b2ff99ae04172b',
    'zen.source.tar.zst': '90e9e7628b15f61e26d53fb49adfe1e8dd17dd7d1510ff0b246938364f967b1e',
}


def release_asset(name):
    WORK.mkdir(exist_ok=True)
    path = WORK / name
    if not path.exists():
        with tempfile.NamedTemporaryFile(dir=WORK, delete=False) as tmp:
            pending = Path(tmp.name)
        try:
            urllib.request.urlretrieve(f'{REPO}/releases/download/{TAG}/{name}', pending)
            verify(pending, ASSETS[name]); pending.rename(path)
        finally:
            pending.unlink(missing_ok=True)
    else:
        verify(path, ASSETS[name])
    return path


def verify(path, expected):
    with path.open('rb') as stream:
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
    if digest != expected:
        raise ValueError(f'Unexpected SHA-256 for {path.name}: {digest}. Aborting.')


def unpack_runtime(path, target):
    # Complete MAR: index = length followed by (offset, length, flags, name\0).
    # Only called after release SHA verification. Do not run the update manifest.
    raw = path.read_bytes()
    if raw[:4] != b'MAR1':
        raise ValueError('Not a complete Mozilla archive')
    idx, = struct.unpack_from('>I', raw, 4)
    size, = struct.unpack_from('>I', raw, idx)
    cursor = idx + 4
    if cursor + size != len(raw):
        raise ValueError('Bad MAR index length')
    while cursor < len(raw):
        offset, length, _ = struct.unpack_from('>III', raw, cursor)
        end = raw.index(b'\0', cursor + 12)
        filename = raw[cursor + 12:end].decode('utf8'); cursor = end + 1
        dest = (target / filename).resolve()
        if target not in dest.parents or offset + length > idx:
            raise ValueError(f'Invalid MAR entry: {filename}')
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(lzma.decompress(raw[offset:offset + length]))
    if not (target / 'zen.exe').is_file():
        raise ValueError('Missing Windows desktop executable')


def materialize(kind):
    asset = 'windows.mar' if kind == 'runtime' else 'zen.source.tar.zst'
    path = release_asset(asset)
    target = WORK / kind
    if target.exists():
        if (target / '.zenith-release').read_text().strip() != REVISION:
            raise ValueError(f'Not our pinned development tree: {target}')
        print(target); return
    with tempfile.TemporaryDirectory(prefix=f'{kind}-', dir=WORK) as stage:
        tree = Path(stage) / 'tree'; tree.mkdir()
        if kind == 'runtime':
            unpack_runtime(path, tree)
        else:
            # Windows bsdtar supports Zstandard and native long paths.
            subprocess.run(['tar', '-xf', str(path), '-C', str(tree)], check=True)
            if not (tree / 'mach').is_file():
                raise ValueError('Release archive did not contain a mach source tree')
        (tree / '.zenith-release').write_text(REVISION + '\n')
        tree.rename(target)
    print(target)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('kind', choices=('source', 'runtime'))
    materialize(parser.parse_args().kind)
