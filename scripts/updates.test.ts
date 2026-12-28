import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error -- Gecko ES module with pure exported helpers
import {
  buildApplyScript,
  compareStableVersions,
  isAllowedDownloadUrl,
  mapNativeUpdateState,
  parseSha256Digest,
  parseStableVersion,
  selectUpdateFromRelease,
  usesNativeUpdater,
} from "../apps/desktop/firefox/src/zenith/updates/ZenithUpdateService.sys.mjs";

const baseRelease = {
  tag_name: "v0.9.0",
  draft: false,
  prerelease: false,
  html_url: "https://github.com/Drakaniia/Zenith/releases/tag/v0.9.0",
  assets: [
    {
      name: "firefox-162.0.3.en-US.win64.zip",
      browser_download_url:
        "https://github.com/Drakaniia/Zenith/releases/download/v0.9.0/firefox-162.0.3.en-US.win64.zip",
      size: 200_000_000,
    },
    {
      name: "firefox-162.0.3.en-US.win64.installer.exe",
      browser_download_url:
        "https://github.com/Drakaniia/Zenith/releases/download/v0.9.0/firefox-162.0.3.en-US.win64.installer.exe",
      size: 150_000_000,
      digest:
        "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    },
  ],
};

test("parses and compares stable semver versions only", () => {
  assert.deepEqual(parseStableVersion("v0.8.1"), [0, 8, 1]);
  assert.deepEqual(parseStableVersion("1.2.3"), [1, 2, 3]);
  assert.equal(parseStableVersion("v0.9.0-preview.1"), null);
  assert.equal(parseStableVersion("not-a-version"), null);
  assert.ok(compareStableVersions("0.10.0", "0.9.9") > 0);
  assert.equal(compareStableVersions("v1.2.3", "1.2.3"), 0);
  assert.ok(compareStableVersions("1.0.0", "1.0.1") < 0);
});

test("selects only newer stable GitHub releases with trusted installer assets", () => {
  const picked = selectUpdateFromRelease(baseRelease, "0.8.1");
  assert.equal(picked?.version, "0.9.0");
  assert.equal(picked?.assetName, "firefox-162.0.3.en-US.win64.installer.exe");
  assert.equal(picked?.expectedSize, 150_000_000);
  assert.equal(
    picked?.sha256,
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  );

  assert.equal(selectUpdateFromRelease(baseRelease, "0.9.0"), null);
  assert.equal(selectUpdateFromRelease(baseRelease, "0.9.1"), null);
  assert.equal(
    selectUpdateFromRelease({ ...baseRelease, draft: true }, "0.8.1"),
    null,
  );
  assert.equal(
    selectUpdateFromRelease({ ...baseRelease, prerelease: true }, "0.8.1"),
    null,
  );
  assert.equal(
    selectUpdateFromRelease(
      { ...baseRelease, tag_name: "v0.9.0-preview.1" },
      "0.8.1",
    ),
    null,
  );
  assert.equal(
    selectUpdateFromRelease(
      {
        ...baseRelease,
        assets: [
          {
            name: "zenith.installer.exe",
            browser_download_url: "https://evil.example/zenith.installer.exe",
          },
        ],
      },
      "0.8.1",
    ),
    null,
  );
});

test("validates download URLs, SHA-256 digests, and apply script flags", () => {
  assert.equal(
    isAllowedDownloadUrl(
      "https://github.com/Drakaniia/Zenith/releases/download/v0.9.0/a.exe",
    ),
    true,
  );
  assert.equal(
    isAllowedDownloadUrl(
      "https://objects.githubusercontent.com/github-production-release-asset/a.exe",
    ),
    true,
  );
  assert.equal(
    isAllowedDownloadUrl(
      "https://release-assets.githubusercontent.com/a.exe",
    ),
    true,
  );
  assert.equal(
    isAllowedDownloadUrl("http://github.com/Drakaniia/Zenith/a.exe"),
    false,
  );
  assert.equal(isAllowedDownloadUrl("https://evil.example/a.exe"), false);

  assert.equal(parseSha256Digest("sha256:bad"), null);
  assert.equal(
    parseSha256Digest(
      "sha256:ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789",
    ),
    "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
  );

  const script = buildApplyScript();
  assert.match(script, /Wait-Process -Id \$ParentPid -Timeout 60/);
  assert.match(script, /if \(Get-Process -Id \$ParentPid/);
  assert.match(script, /\/S/);
  assert.match(script, /\/PreventRebootRequired=true/);
  assert.match(script, /`\"\/InstallDirectoryPath=\$InstallDir`\"/);
  assert.match(script, /\} finally \{[\s\S]*Start-Process -FilePath \$ExePath/);
  assert.match(script, /apply-update\.log/);
});

test("detects native MAR updater mode and maps Gecko updater states", () => {
  assert.equal(
    usesNativeUpdater({
      updateURL: "https://drakaniia.github.io/Zenith/updates/win64/update.xml",
      hasUpdateService: true,
    }),
    true,
  );
  assert.equal(usesNativeUpdater({ updateURL: "", hasUpdateService: true }), false);
  assert.equal(
    usesNativeUpdater({
      updateURL: "https://drakaniia.github.io/Zenith/updates/win64/update.xml",
      hasUpdateService: false,
    }),
    false,
  );

  const consts = {
    STATE_IDLE: 1,
    STATE_DOWNLOADING: 2,
    STATE_STAGING: 4,
    STATE_PENDING: 5,
    STATE_SWAP: 6,
    STATE_DOWNLOAD_FAILED: 7,
  };
  assert.deepEqual(mapNativeUpdateState(consts.STATE_PENDING, consts, "0.9.0"), {
    status: "ready",
    latestVersion: "0.9.0",
    progress: 100,
    error: "",
  });
  assert.deepEqual(
    mapNativeUpdateState(consts.STATE_DOWNLOADING, consts, "", "0.9.0"),
    { status: "downloading", latestVersion: "0.9.0", progress: 0, error: "" },
  );
  assert.equal(mapNativeUpdateState(consts.STATE_IDLE, consts), null);
  assert.equal(
    mapNativeUpdateState(consts.STATE_DOWNLOAD_FAILED, consts)?.status,
    "error",
  );
});
