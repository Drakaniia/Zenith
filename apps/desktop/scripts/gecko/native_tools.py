"""Prepare the pinned native Gecko prerequisites without invoking mach or changing any SDK.

py -3.11 -B apps/desktop/scripts/gecko/native_tools.py [--offline]
Caches live in .gecko-work; an official cached Cargo .crate is also accepted read-only.
"""
import argparse
from contextlib import contextmanager
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import urllib.request

from release import WORK, verify

WASI_RELEASE = 'https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-26/'


@dataclass(frozen=True)
class Asset:
    root: str
    name: str
    url: str
    sha256: str


def wasi_asset(root, checksum):
    name = root + '.tar.gz'
    return Asset(root, name, WASI_RELEASE + name, checksum)


SYSROOT = wasi_asset('wasi-sysroot-26.0', '194c8f985942d083420bed1a0af3e3a2eeb3bd41bdd0b504c73322e31c08ba41')
RUNTIME = wasi_asset('libclang_rt-26.0', 'c358697c3b5cc691d56a8e794e945bc71861acec5838614806907b79e0a8d11a')
# Same crates.io package and checksum as apps/desktop/src-tauri/Cargo.lock (not Gecko's shim).
WINDOWS = Asset('windows-0.62.2', 'windows-0.62.2.crate',
                'https://static.crates.io/crates/windows/windows-0.62.2.crate',
                '527fadee13e0c05939a6a05d5bd6eec6cd2e3dbd648b9f8e447c6518133d8580')
BUILTINS = 'wasm32-unknown-wasi/libclang_rt.builtins.a'
DXC = 'dxc-x86_64-pc-windows-msvc'


@contextmanager
def exclusive(work):
    lock = work / '.native-tools.lock'
    try:
        lock.mkdir()
    except FileExistsError:
        raise ValueError(f'Another preparation is active. If it has exited, remove {lock} and retry.') from None
    try:
        yield
    finally:
        lock.rmdir()


def archive(work, tmp, asset, offline):
    cached = work / asset.name
    candidates = [cached]
    if asset == WINDOWS:
        cargo = Path(os.environ.get('CARGO_HOME') or Path.home() / '.cargo')
        candidates.extend(sorted((cargo / 'registry/cache').glob('*/' + asset.name)))
    for path in candidates:
        if path.is_file():
            verify(path, asset.sha256)
            return path
    if offline:
        raise ValueError(f'Offline cache miss: place {asset.url} at {cached}')
    pending = tmp / asset.name
    print(f'Fetching {asset.url}', flush=True)
    urllib.request.urlretrieve(asset.url, pending)
    verify(pending, asset.sha256)
    pending.rename(cached)
    return cached


def unpack(path, asset, dest, only=None):
    """Only ordinary files/directories strictly under the expected archive root."""
    seen = set()
    with tarfile.open(path, 'r|gz') as tar:
        for member in tar:
            parts = member.name.split('/')
            if (parts[0] != asset.root or not (member.isdir() or member.isreg()) or
                    any(not re.fullmatch(r'[\w.+-]+', p, re.ASCII) or p.endswith('.') or
                        re.fullmatch(r'(?i:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?', p)
                        for p in parts) or member.name.lower() in seen):
                raise ValueError(f'Unsafe or duplicate {asset.name} member: {member.name}')
            seen.add(member.name.lower())
            if only and '/'.join(parts[1:]) != only:
                continue
            target = dest.joinpath(*parts[1:])
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with tar.extractfile(member) as src, target.open('xb') as out:
                    shutil.copyfileobj(src, out)


def require_directory(path):
    path.mkdir(exist_ok=True)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError(f'Refusing redirected directory: {path}')


def clang_headers(work):
    path = str(work / 'host-tools/bin') + os.pathsep + os.environ['PATH']
    clang = shutil.which('clang', path=path)
    if not clang:
        raise ValueError('clang not found on the native build PATH; install LLVM first.')
    resource = subprocess.check_output([clang, '-print-resource-dir'], text=True).strip()
    headers = Path(resource) / 'include'
    if not headers.is_absolute() or not (headers / 'stddef.h').is_file():
        raise ValueError(f'clang reported unusable resource headers: {headers}')
    return headers


def tree_digest(root, *, skip=None):
    digest = hashlib.sha256()
    if root.resolve() != root.absolute():
        raise ValueError(f'Refusing redirected input tree: {root}')
    for folder, dirs, files in os.walk(root):
        dirs.sort()
        for name in sorted(dirs + files):
            path = Path(folder) / name
            if path == skip:
                continue
            info = path.lstat()
            if (not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode)) or
                    getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
                raise ValueError(f'Refusing redirected or non-regular input: {path}')
            digest.update(path.relative_to(root).as_posix().encode() + b'\0')
            if stat.S_ISREG(info.st_mode):
                with path.open('rb') as stream:
                    digest.update(hashlib.file_digest(stream, 'sha256').digest())
    return digest.hexdigest()


def stage_inputs(work, tmp, headers, offline):
    assets = (SYSROOT, RUNTIME, WINDOWS)
    archives = [archive(work, tmp, a, offline) for a in assets]
    dest = work / 'native-tools'
    tree = tmp / 'tree'
    inputs = [a.sha256 for a in assets] + [tree_digest(headers)]
    if dest.exists():
        marker = dest / '.inputs'
        expected = {'inputs': inputs, 'contents': tree_digest(dest, skip=marker)}
        if not marker.is_file() or marker.read_text(encoding='utf8') != json.dumps(expected):
            raise ValueError(f'Incomplete or stale native inputs. Move aside {dest} and prepare again.')
        return
    unpack(archives[0], SYSROOT, tree / SYSROOT.root)
    unpack(archives[1], RUNTIME, tree / 'wasi-resources/lib', only=BUILTINS)
    shutil.copytree(headers, tree / 'wasi-resources/include')
    unpack(archives[2], WINDOWS, tree / WINDOWS.root)
    required = (f'{SYSROOT.root}/include/wasm32-wasi/stdio.h', f'{SYSROOT.root}/lib/wasm32-wasi/libc.a',
                'wasi-resources/lib/' + BUILTINS, 'wasi-resources/include/stddef.h',
                f'{WINDOWS.root}/Cargo.toml', f'{WINDOWS.root}/src/lib.rs')
    if not all((tree / name).is_file() for name in required):
        raise ValueError('Pinned inputs do not contain the expected WASI/Clang/Cargo layout.')
    (tree / '.inputs').write_text(json.dumps({'inputs': inputs, 'contents': tree_digest(tree)}), encoding='utf8')
    tree.rename(dest)


def sdk_candidates():
    roots = []
    if os.environ.get('WindowsSdkDir'):
        roots.append(Path(os.environ['WindowsSdkDir']))
    if os.environ.get('ProgramFiles(x86)'):
        roots.append(Path(os.environ['ProgramFiles(x86)']) / 'Windows Kits/10')
    for root in dict.fromkeys(roots):
        yield root / 'Redist/D3D/x64/dxcompiler.dll'
        versions = [p for p in (root / 'bin').glob('*') if re.fullmatch(r'\d+(?:\.\d+){3}', p.name)]
        for version in sorted(versions, key=lambda p: tuple(map(int, p.name.split('.'))), reverse=True):
            yield version / 'x64/dxcompiler.dll'


def signed_sdk_dll(path):
    if not path.is_file():
        return False
    with path.open('rb') as stream:
        header = stream.read(64)
        if len(header) != 64 or header[:2] != b'MZ':
            return False
        stream.seek(int.from_bytes(header[60:64], 'little'))
        if stream.read(6) != b'PE\0\0\x64\x86':
            return False
    ps = Path(os.environ['SystemRoot']) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
    check = ("$s = Get-AuthenticodeSignature -LiteralPath $env:ZENITH_DXC; "
             "if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch "
             "'(^|, )O=Microsoft Corporation(,|$)') { exit 1 }")
    # Strip PSModulePath so pwsh 7 callers don't break Windows PowerShell 5.1 module autoloading.
    env = {k: v for k, v in os.environ.items() if k.upper() != 'PSMODULEPATH'}
    env['ZENITH_DXC'] = str(path)
    return subprocess.run([str(ps), '-NoProfile', '-NonInteractive', '-Command', check],
                          env=env, check=False).returncode == 0


def stage_dxc(work, tmp):
    # This Gecko revision consumes DXC only via bootstrap_path(), not an SDK env var.
    pending = tmp / 'dxcompiler.dll'
    for source in sdk_candidates():
        if not source.is_file():
            continue
        shutil.copyfile(source, pending)
        if signed_sdk_dll(pending):
            break
    else:
        raise ValueError('No valid Microsoft-signed x64 Windows SDK dxcompiler.dll. Install the SDK or set WindowsSdkDir.')
    state = work / 'mozbuild-state'
    require_directory(state)
    require_directory(state / DXC)
    target = state / DXC / pending.name
    with pending.open('rb') as stream:
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
    if target.is_file():
        with target.open('rb') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() == digest:
                return
    pending.replace(target)
    print(f'Staged {source} (SHA-256 {digest})')


def prepare(work=WORK, *, offline=False):
    if sys.platform != 'win32':
        raise ValueError('This prerequisite configuration targets Windows x64 only.')
    require_directory(work)
    with exclusive(work), tempfile.TemporaryDirectory(prefix='native-', dir=work) as name:
        tmp = Path(name)
        stage_inputs(work, tmp, clang_headers(work), offline)
        stage_dxc(work, tmp)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--offline', action='store_true', help='Use cached archives only; fail on a miss.')
    try:
        prepare(offline=parser.parse_args().offline)
        print(f'Native prerequisites ready in {WORK}')
    except (OSError, ValueError, tarfile.TarError, subprocess.CalledProcessError) as err:
        sys.exit(f'Native tool preparation failed: {err}')
