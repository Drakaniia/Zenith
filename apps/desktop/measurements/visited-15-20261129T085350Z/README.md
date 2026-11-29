# Pre-change Windows release baseline: 15 visited tabs

**Five sequential, fresh-profile captures: median 782.2 MiB private bytes, 1,282.1 MiB summed working set, 2,609 ms UI-ready.** Each settled tree contained 21 processes and all 15 documents answered a fresh challenge. This is a baseline for the previously staged binary, not a build of the dirty tree, an HLS correctness test, or a before/after comparison.

## Actual workload and results

| Run | UI-ready (ms) | Seconds after visits | Private (MiB) | WS (MiB) | Host RAM used before → settled |
|---:|---:|---:|---:|---:|---:|
| 1 | 2,609 | 16.00 | 762.7 | 984.6 | 88.1% → 93.6% |
| 2 | 4,591 | 15.92 | 786.7 | 1,395.3 | 89.5% → 89.6% |
| 3 | 3,310 | 15.99 | 803.8 | 1,067.5 | 80.8% → 82.2% |
| 4 | 1,230 | 16.96 | 782.2 | 1,282.1 | 74.0% → 87.5% |
| 5 | 1,037 | 15.91 | 768.6 | 1,406.7 | 81.3% → 87.0% |
| 5, ten minutes | — | 601.20 | 811.4 | 238.0 | 99.8% at sample |

Median settled role totals (independent column medians, so not an additive breakdown of the median run):

| CEF process role | Count | Private (MiB) | WS (MiB) |
|---|---:|---:|---:|
| Zenith host + CEF browser | 1 | 109.9 | 167.2 |
| GPU | 1 | 258.4 | 172.6 |
| Utility | 2 | 26.0 | 52.6 |
| Renderer | 17 | 384.2 | 889.6 |

`run-1.json` through `run-5.json` are the raw measurements, with per-process and per-role bytes. Both totals reconcile to the individual processes at every 15-document sample. Private bytes are private committed memory, not necessarily resident; Windows working sets can count shared pages multiple times. The GPU-process row is process memory, not dedicated video RAM. The 8,300,781,568-byte Windows 11 host (build 26200) was in ordinary use, not controlled idle. No artificial pressure, trims, priority changes, or cache flushes. Natural system load was high: **do not interpret the ten-minute WS drop as freed private memory or a normal low-load steady state**. The fifth run's private bytes rose by 42.8 MiB between the two snapshots; two points in one soak do not establish a leak.

**Hot switches.** For the same six draft/video/call switches per run, the recorded time from posting a shortcut to the target tab container becoming visible was median 16.37 ms, nearest-rank p95 28.47 ms, max 1,020.47 ms (30 switches). During the additional 58 switches in run 5, median was 21.89 ms, p95 1,007.51 ms, max 3,344.16 ms. A missed shortcut is retried after one second, included in the latency. This is neither physical input-to-photon nor proof of a fresh composited frame; long tails cannot be attributed solely to page rendering.

**Ten minutes.** The same 15 document nonces responded, including the untouched draft. The looped local VP8/WebM had advanced from 277 to 7,259 frames, and the silent connected local WebRTC call from 109 to 3,020 received RTP video packets. This exercises media playback and WebRTC, **not HLS**. No camera or microphone was used.

**After-close and teardown limitations.** No credible one-tab reclamation result: close commands stopped producing the expected session changes or the host window disappeared. A read-only observer sampled run 5 three seconds after the session first reported 14 saved tabs, with the draft removed: 621.3 MiB private, 193.3 MiB WS (14 processes; 100% ambient host RAM use). It did not re-challenge those documents. Closing/shutdown was already in progress; this is not a settled 14-live-tab sample and the difference is not a per-tab savings estimate. The attached `after-first-close.json` records this observation. The raw fifth run is intentionally marked `failed`: its valid settled and ten-minute captures were saved before teardown failed (owned processes and cache file lock). This is **five valid settled samples, one valid soak, four clean harness exits**, not five successful teardowns.

**Final cleanup recheck (read-only):** Neither remaining recorded process identity (PID 8720 or 9344, each checked by PID and creation time) was present. The exact previously locked cache journal allowed an exclusive read-open. The fifth throwaway profile directory `zenith-15-visited-oibxt4l9` remained under the runner's temporary directory; nothing else was terminated or deleted during this recheck.

## Reproduction and provenance

From the repository root, on Windows with Python 3.11+, `psutil` (measured with 7.2.1) and the fully staged release:

```text
python -B apps/desktop/scripts/measure-visited.py --soak-run 5
```

The harness SHA-256 verifies every staged manifest entry before launching and builds the six-second test clip once with the bundled `media-tools/ffmpeg.exe`. Binary: `apps/desktop/src-tauri/target/release/zenith.exe`, Zenith **0.3.1**, CEF `156.0.31+ge603d97+chromium-156.0.8078.100`. Relevant SHA-256s:

- Bootstrap `zenith.exe`: `319a4408c7a79e90d855f2775f105f9ed54ebd9e2a7ed2e96d01c3b7125ab779`
- Application `zenith.dll`: `6b15058b77d5b84ba5b960a8b9b094fdf2cd867a68089d2f482ba69cc212e616`
- Runtime `libcef.dll`: `058e4ec7e02e2b5f0544463a7f54b1e9b055e62c71407e696d2e89024429c32b`

Every run gets a new `ZENITH_PROFILE_DIR`. `ZENITH_PERF` captures the app's `ui_ready` marker, not navigation time; no browser-debug endpoint, global keystrokes, installed extensions, normal profile or unrelated process is used. This measures fresh application profiles with a normally cached executable, not an OS cold boot. The test restores 15 initially cold entries, explicitly selects each, checks the selected URL and loaded title, and identifies its distinct visible native container. Fifteen loopback IPv4 addresses provide distinct sites/origins without internet content variability. Page 1 is a programmatically populated unsaved textarea, page 2 a muted 320×180/12 fps video, page 3 a real local WebRTC canvas-video call; the other 12 are 80-item DOM documents. This is synthetic, not a representative sample of live internet sites.

Timed tab sleeping and hidden-tab suspension are off in the throwaway profiles. At each 15-tab sample, a fresh server challenge requires every fixture document to report the expected page ID, title, `complete` state and original random document nonce. The media and draft have additional state/progress checks. A saved URL, cached title, WebM request, or renderer count alone never qualifies. See `../../scripts/measure-visited.py` and `../../scripts/measure-visited.html`.

**Pilot exclusions.** Sibling `visited-15-20261129T084619Z`: unconfirmed first tab selection; no memory sample. `visited-15-20261129T084904Z`: two valid 15-document snapshots but subsequent close-count validation failed; pilot excluded. `visited-15-20261129T085217Z`: first run measured, second failed visit to tab 2; sequence excluded. Only the five JSONs in this directory contribute to the reported medians.
