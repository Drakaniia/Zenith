import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const bin = process.env.ZENITH_FIREFOX_BIN || "apps/desktop/engine/obj-zenith/dist/bin/firefox.exe";
const mp4 = readFileSync("apps/desktop/firefox/fixtures/inline.mp4");
const profile = mkdtempSync(join(tmpdir(), "zenith-ff-smoke-"));
writeFileSync(join(profile, "user.js"), 'user_pref("zenith.welcome.seen", true);\n');

let proc;
let done = false;
const cleanup = () => {
  if (done) return;
  done = true;
  try { proc?.kill(); } catch {}
  try { server.close(); } catch {}
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
};

const server = createServer((req, res) => {
  if (req.url === "/clip.mp4") {
    res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": mp4.length }).end(mp4);
    return;
  }
  if (req.url?.startsWith("/done?")) {
    const data = JSON.parse(decodeURIComponent(req.url.slice(6)));
    res.writeHead(200).end("ok");
    cleanup();
    console.log("Playback result:", data);
    assert.equal(data.canPlayMp4, "probably", "Expected H.264/AAC canPlayType=probably");
    assert.equal(data.mseH264, true, "Expected MSE H.264/AAC support");
    assert.equal(data.err, null, `Unexpected video error: ${data.err}`);
    assert.ok(data.w > 0 && data.t > 0.1, `Expected video to decode and advance: ${JSON.stringify(data)}`);
    console.log("PASS: H.264/AAC MP4 decoded and played in Zenith Firefox.");
    process.exit(0);
  }
  res.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html>
    <video id="v" muted autoplay playsinline src="/clip.mp4"></video>
    <script>
      const v = document.getElementById("v");
      const info = () => ({
        canPlayMp4: v.canPlayType('video/mp4; codecs="avc1.42E01E, mp4a.40.2"'),
        mseH264: MediaSource.isTypeSupported('video/mp4; codecs="avc1.42E01E, mp4a.40.2"'),
        w: v.videoWidth,
        t: v.currentTime,
        err: v.error?.message || null,
      });
      const finish = () => fetch("/done?" + encodeURIComponent(JSON.stringify(info())));
      v.addEventListener("error", finish);
      const iv = setInterval(() => {
        if (v.videoWidth > 0 && v.currentTime > 0.1) { clearInterval(iv); finish(); }
      }, 100);
      setTimeout(() => { clearInterval(iv); finish(); }, 10000);
    </script>`);
});

server.listen(0, "127.0.0.1", () => {
  const url = `http://127.0.0.1:${server.address().port}/`;
  proc = spawn(bin, ["-headless", "-no-remote", "-profile", profile, url], { stdio: "ignore" });
  setTimeout(() => {
    cleanup();
    console.error("FAIL: Timed out waiting for Zenith Firefox playback smoke test.");
    process.exit(1);
  }, 20000);
});
