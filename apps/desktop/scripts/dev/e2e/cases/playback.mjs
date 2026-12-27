import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { clickSelector, evalIn, invoke, openUrl, page, waitFor } from "../harness.mjs";

// Two seconds of solid blue, VP9 or baseline H.264 with silent AAC audio.
// A player script from another host upgrades a direct file link to inline playback.
async function playback(format) {
  const clip = readFileSync(new URL(`../fixtures/inline.${format}`, import.meta.url));
  const server = createServer((req, res) => {
    if (req.url === "/player.js") {
      res.writeHead(200, { "Content-Type": "text/javascript" }).end(`
        const video = document.querySelector("video");
        document.querySelector("a").onclick = event => {
          event.preventDefault();
          video.play().catch(e => document.title = e.name);
        };
      `);
    } else if (req.url.startsWith("/clip.")) {
      res.writeHead(200, { "Content-Type": `video/${format}`, "Content-Length": clip.length }).end(clip);
    } else {
      res.writeHead(200, { "Content-Type": "text/html" }).end(`
        <video preload="none" src="/clip.${format}?token=local"></video>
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
  } finally {
    server.close();
  }
}

export const scenarios = [
  { name: "inline-webm", fn: () => playback("webm") },
  { name: "inline-mp4", fn: async () => {
    if (!process.argv.includes("--only") && !(await invoke("engine_info")).proprietaryCodecs)
      return "skipped on stock CEF (use --only inline-mp4 to require H.264/AAC)";
    await playback("mp4");
  } },
];
