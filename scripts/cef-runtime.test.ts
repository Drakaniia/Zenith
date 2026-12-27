import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../cef-build/", import.meta.url));
const windows = { skip: process.platform !== "win32" };
function run(script: string, ...args: string[]) {
  return spawnSync("powershell", [
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(root, script), ...args,
  ], { encoding: "utf8" });
}

test("codec build passes separate GN assignments without changing the CEF API", windows, () => {
  const check = run("build-cef.ps1", "-CheckOnly", "-CodecsOnly");
  assert.equal(check.status, 0, check.stderr);
  const args = check.stdout.match(/GN_DEFINES: (.+)/)?.[1].split(/\s+/);
  assert.ok(args?.includes("proprietary_codecs=true"));
  assert.ok(args?.includes("ffmpeg_branding=Chrome"));
  assert.match(check.stdout, /Patches:\s+0/);
});

test("codec staging rejects a mixed release or a same-size replacement DLL", windows, (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zenith-runtime-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "locales"));
  const pin = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
  const files = readFileSync(join(root, "runtime-files.txt"), "utf8").trim().split(/\r?\n/).map(path => {
    writeFileSync(join(dir, path), path);
    return { path, sha256: createHash("sha256").update(path).digest("hex") };
  });
  const check = (cefVersion: string) => {
    writeFileSync(join(dir, "runtime-manifest.json"), JSON.stringify({
      cefVersion, chromiumVersion: pin.chromium.version, codecsOnly: true, files,
    }));
    return run("verify-runtime.ps1", "-RuntimeDir", dir);
  };
  const valid = check(pin.cef.version);
  assert.equal(valid.status, 0, valid.stderr);
  assert.notEqual(check("other").status, 0);
  writeFileSync(join(dir, "libcef.dll"), "libxxx.dll");
  assert.notEqual(check(pin.cef.version).status, 0);
});
