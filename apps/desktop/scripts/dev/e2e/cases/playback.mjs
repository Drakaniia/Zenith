import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { clickSelector, evalIn, invoke, openUrl, page, session, waitFor } from "../harness.mjs";

// Two seconds of solid blue, VP9 or baseline H.264 with silent AAC audio.
// A player script from another host upgrades a direct file link to inline playback.
async function playback(format, streaming = false) {
  const clip = readFileSync(new URL(`../fixtures/inline.${format}`, import.meta.url));
  const server = createServer((req, res) => {
    if (req.url === "/player.js") {
      res.writeHead(200, { "Content-Type": "text/javascript" }).end(`
        const video = document.querySelector("video");
        window.nativePlayback = [MediaSource.prototype.addSourceBuffer,
          SourceBuffer.prototype.appendBuffer, HTMLMediaElement.prototype.setMediaKeys]
          .every(method => !method || Function.prototype.toString.call(method).includes("[native code]"));
        window.playerSource = video.src;
        document.querySelector("a").onclick = event => {
          event.preventDefault();
          if (${streaming}) {
            const source = new MediaSource();
            source.addEventListener("sourceopen", async () => {
              const bytes = await fetch(document.querySelector("a").href).then(r => r.arrayBuffer());
              const buffer = source.addSourceBuffer('video/webm; codecs="vp9"');
              buffer.addEventListener("updateend", () => source.endOfStream(), { once: true });
              buffer.appendBuffer(bytes);
            }, { once: true });
            window.playerSource = video.src = URL.createObjectURL(source);
          }
          video.play().catch(e => document.title = e.name);
        };
      `);
    } else if (req.url.startsWith("/clip.")) {
      res.writeHead(200, { "Content-Type": `video/${format}`, "Content-Length": clip.length }).end(clip);
    } else {
      res.writeHead(200, { "Content-Type": "text/html" }).end(`
        <video width="320" height="180" preload="none" src="/clip.${format}?token=local"></video>
        <a href="/clip.${format}?token=local">Play</a>
        <script src="http://localhost:${server.address().port}/player.js"></script>
      `);
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/watch`;
    await openUrl(url);
    const target = await page(url);
    await waitFor(() => evalIn(target, "document.readyState === 'complete'"), "player loaded");
    if (!await evalIn(target, "window.nativePlayback"))
      throw new Error("Site player loaded without native media APIs");
    await (await session(target)).send("Input.dispatchMouseEvent", {
      type: "mouseMoved", x: 100, y: 100,
    });
    if (await evalIn(target, "!!document.querySelector('zenith-media-button') || !!window.__zenithRemoveMediaButton"))
      throw new Error("Unexpected video download overlay");
    await clickSelector(target, "a");
    const result = await waitFor(async () => {
      const state = await evalIn(target, `(() => {
        const v = document.querySelector('video');
        return { url: location.href, error: v?.error?.message, time: v?.currentTime, width: v?.videoWidth,
          audioBytes: v?.webkitAudioDecodedByteCount };
      })()`);
      if (state.url !== url || state.error) return state;
      return state.width === 64 && state.time > 0.1 && (format !== "mp4" || state.audioBytes > 0) && state;
    }, "video progressing in the original page");
    if (result.url !== url || result.error) throw new Error(JSON.stringify(result));
    if (!await evalIn(target, "document.querySelector('video') === video && !video.controls && video.currentSrc === window.playerSource"))
      throw new Error("Playback replaced the site's element, controls or source");
  } finally {
    server.close();
  }
}

export const scenarios = [
  { name: "inline-webm", fn: () => playback("webm") },
  { name: "inline-mse", fn: () => playback("webm", true) },
  { name: "inline-mp4", fn: async () => {
    if (!process.argv.includes("--only") && !(await invoke("engine_info")).proprietaryCodecs)
      return "skipped on stock CEF (use --only inline-mp4 to require H.264/AAC)";
    await playback("mp4");
  } },
];
