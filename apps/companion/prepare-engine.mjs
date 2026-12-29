// Sources for the Windows interop tests and the patched Rust engine.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const base = fileURLToPath(new URL(".", import.meta.url));
const revision = "eed8f90a4d49ddbc2498a5b7ca089bce4fe6371a";
const patch = join(base, "tests/interop/hybrid.patch");
const target = join(base, "target");
const stamp = join(target, "nano/.zenith-revision");
const id = revision + " " + createHash("sha256").update(readFileSync(patch)).digest("hex");
const inputs = [
  "LICENSE", "src/core/bencode.rs", "src/bittorrent/torrent_create.rs",
  "src/bittorrent/v2.rs", "vendor/librqbit", "vendor/librqbit-dualstack-sockets",
  "vendor/librqbit-peer-protocol", "vendor/librqbit-tracker-comms",
];

if (!existsSync(stamp) || readFileSync(stamp, "utf8") !== id) {
  mkdirSync(target, {recursive: true});
  const cache = join(target, "nanotorrent.git");
  const git = (...args) => execFileSync("git", args, { cwd: base, windowsHide: true });
  if (!existsSync(join(cache, "HEAD")) || !existsSync(join(cache, "config"))) {
    git("init", "--bare", cache);
  }
  const cacheGit = (...args) => git("--git-dir", cache, ...args);
  if (!existsSync(join(cache, "refs/tags", revision.slice(0, 12)))) {
    cacheGit("fetch", "--depth=1", "https://github.com/Power2All/nanotorrent.git", revision);
    cacheGit("tag", revision.slice(0, 12), revision);
  }
  const archive = join(target, "nano.tar");
  cacheGit("archive", "--output", archive, revision, ...inputs);
  mkdirSync(join(target, "nano"), { recursive: true });
  execFileSync("tar", ["-xf", archive, "-C", join(target, "nano")], { windowsHide: true });
  git("-C", join(base, "../.."), "apply", "--directory=apps/companion/target/nano", patch);
  writeFileSync(stamp, id);
}
