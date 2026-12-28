"""Windows loopback tests. Run with uv run --python 3.11 --with libtorrent==2.1.3 run.py."""
import subprocess
import socket
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import libtorrent as lt

HERE = Path(__file__).resolve().parent
TARGET = HERE.parents[1] / "target"
EXE = TARGET / "debug" / "examples" / "zenith-torrent-interop.exe"
SETTINGS = dict(listen_interfaces="127.0.0.1:0", outgoing_interfaces="127.0.0.1",
                enable_dht=False, enable_lsd=False, enable_natpmp=False, enable_upnp=False,
                enable_incoming_utp=False, enable_outgoing_utp=False, dht_bootstrap_nodes="")
FORMATS = {"v1": lt.create_torrent.v1_only, "v2": lt.create_torrent.v2_only, "hybrid": 0}


def wait_seed(handle):
    deadline = time.monotonic() + 22
    while not handle.status().is_seeding:
        if time.monotonic() >= deadline:
            status = handle.status()
            raise TimeoutError(f"{status.state} {status.progress:.1%} {status.errc.message()}")
        time.sleep(0.05)


def fixture(root, form, multi):
    files = {"fixture.bin": bytes(range(251)) * 1701}
    if multi:
        files = {"folder/" + path: data for path, data in files.items()}
        files["folder/sub/second.bin"] = bytes(range(233)) * 901
    storage = lt.file_storage()
    for path, data in files.items():
        (root / path).parent.mkdir(exist_ok=True, parents=True)
        (root / path).write_bytes(data)
        storage.add_file(path, len(data))
    builder = lt.create_torrent(storage, 65536, FORMATS[form])
    lt.set_piece_hashes(builder, str(root))
    path = root / "source.torrent"
    path.write_bytes(lt.bencode(builder.generate()))
    return path, files


def verify(root, files, label):
    for name, data in files.items():
        matches = [p for p in root.rglob(Path(name).name) if p.is_file()]
        if len(matches) != 1 or matches[0].read_bytes() != data:
            found = [(str(p.relative_to(root)), p.stat().st_size) for p in root.rglob("*") if p.is_file()]
            raise ValueError(f"[{label}] Wrong contents for {name}; found={found}")


def transfer(root, form, magnet, multi):
    dest = root / "down"
    dest.mkdir()
    path, files = fixture(root, form, multi)
    ti = lt.torrent_info(str(path))
    seed = lt.session(SETTINGS)
    params = lt.add_torrent_params()
    params.ti = ti
    params.save_path = str(root)
    handle = seed.add_torrent(params)
    wait_seed(handle)
    uri = lt.make_magnet_uri(ti)
    source = uri if magnet else str(path)
    subprocess.run([EXE, source, f"127.0.0.1:{seed.listen_port()}"], cwd=dest,
                   check=True, timeout=35)
    verify(dest, files, "dest")
    seed.pause()

    # Reopen without a source peer. Hybrid seeds must also serve v2-only clients.
    with subprocess.Popen([EXE, "restart", "127.0.0.1:0"], cwd=dest,
                          stdout=subprocess.PIPE, text=True) as proc:
        try:
            with ThreadPoolExecutor(1) as reader:
                try:
                    line = reader.submit(proc.stdout.readline).result(timeout=12)
                except TimeoutError:
                    proc.kill()
                    raise
            if not line.startswith("READY "):
                raise RuntimeError("Seed failed to restart")
            port = int(line.strip().rsplit(":", 1)[1])
            if form == "hybrid":
                uri = "magnet:?xt=urn:btmh:1220" + str(ti.info_hashes().v2)
            receiver = lt.session(SETTINGS)
            params = lt.parse_magnet_uri(uri)
            params.save_path = str(root / "verify")
            params.flags &= ~(lt.torrent_flags.paused | lt.torrent_flags.auto_managed)
            received = receiver.add_torrent(params)
            received.connect_peer(("127.0.0.1", port))
            wait_seed(received)
            receiver.pause()
            verify(root / "verify", files, "verify")
        finally:
            proc.terminate()


def check(case):
    with tempfile.TemporaryDirectory() as folder:
        try:
            transfer(Path(folder), *case)
            print("PASS", case, flush=True)
        except Exception as error:
            print("FAIL", case, error, flush=True)
            return False
    return True


def check_proxy(scheme):
    # A rejecting proxy must never result in a direct connection to the seed.
    with tempfile.TemporaryDirectory() as folder, socket.socket() as proxy, socket.socket() as peer:
        root = Path(folder)
        path, _ = fixture(root, "v1", False)
        dest = root / "down"
        dest.mkdir()
        for server in (proxy, peer):
            server.bind(("127.0.0.1", 0))
            server.listen()
            server.settimeout(5)
        target = f"127.0.0.1:{peer.getsockname()[1]}"
        url = f"{scheme}://user:pass@127.0.0.1:{proxy.getsockname()[1]}"
        with subprocess.Popen([EXE, str(path), target, url], cwd=dest) as proc:
            try:
                with proxy.accept()[0] as conn:
                    conn.settimeout(3)
                    if scheme == "http":
                        request = conn.makefile("rb")
                        assert request.readline() == f"CONNECT {target} HTTP/1.1\r\n".encode()
                        assert request.readline() == f"Host: {target}\r\n".encode()
                        assert request.readline() == b"Proxy-Authorization: Basic dXNlcjpwYXNz\r\n"
                        conn.sendall(b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n")
                    else:
                        request = conn.makefile("rb")
                        version, count = request.read(2)
                        assert version == 5 and 2 in request.read(count)
                        conn.sendall(bytes([5, 2]))
                        assert request.read(11) == b"\x01\x04user\x04pass"
                        conn.sendall(bytes([1, 1]))
                    request.close()
                peer.settimeout(1)
                try:
                    peer.accept()[0].close()
                except TimeoutError:
                    print("PASS", scheme, "denied without direct fallback")
                else:
                    raise AssertionError("Proxy bypass")
            finally:
                proc.terminate()


if __name__ == "__main__":
    for protocol in ("http", "socks5h"):
        check_proxy(protocol)
    cases = [(form, magnet, multi) for form in FORMATS
             for multi in (False, True) for magnet in (False, True)]
    with ThreadPoolExecutor(4) as pool:
        raise SystemExit(0 if all(list(pool.map(check, cases))) else 1)
