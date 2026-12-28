/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const STABLE_SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SHA256_DIGEST_RE = /^sha256:([0-9a-f]{64})$/i;
const ALLOWED_DOWNLOAD_HOSTS = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);
const MIN_INSTALLER_BYTES = 1024 * 1024;
const CHECK_TIMEOUT_MS = 15000;
const INITIAL_DELAY_MS = 20000;
const DOWNLOAD_CHUNK_BYTES = 64 * 1024;

const PREF_VERSION = "zenith.app.version";
const PREF_ENABLED = "zenith.updates.enabled";
const PREF_INTERVAL_SEC = "zenith.updates.checkIntervalSec";
const PREF_LAST_CHECK = "zenith.updates.lastCheckTime";
const PREF_API_URL = "zenith.updates.apiUrl";
const PREF_RELEASES_URL = "zenith.updates.releasesUrl";

const DEFAULT_API_URL =
  "https://api.github.com/repos/Drakaniia/Zenith/releases/latest";
const DEFAULT_RELEASES_URL = "https://github.com/Drakaniia/Zenith/releases";
const DEFAULT_INTERVAL_SEC = 6 * 60 * 60;

export function usesNativeUpdater({ updateURL, hasUpdateService } = {}) {
  return Boolean(hasUpdateService && String(updateURL ?? "").trim());
}

export function mapNativeUpdateState(state, ausConsts, readyVersion = "", downloadingVersion = "") {
  if (state === ausConsts.STATE_PENDING) {
    return { status: "ready", latestVersion: readyVersion, progress: 100, error: "" };
  }
  if (state === ausConsts.STATE_STAGING) {
    return { status: "downloading", latestVersion: readyVersion || downloadingVersion, progress: 99, error: "" };
  }
  if (state === ausConsts.STATE_DOWNLOADING || state === ausConsts.STATE_SWAP) {
    return { status: "downloading", latestVersion: downloadingVersion || readyVersion, progress: 0, error: "" };
  }
  if (state === ausConsts.STATE_DOWNLOAD_FAILED) {
    return { status: "error", progress: 0, error: "Update download failed" };
  }
  return null;
}

export function parseStableVersion(tag) {
  const normalized = String(tag ?? "")
    .trim()
    .replace(/^v/i, "");
  const match = STABLE_SEMVER_RE.exec(normalized);
  if (!match) {
    return null;
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareStableVersions(a, b) {
  const pa = Array.isArray(a) ? a : parseStableVersion(a);
  const pb = Array.isArray(b) ? b : parseStableVersion(b);
  if (!pa || !pb) {
    throw new Error(`Invalid stable version comparison: ${a} vs ${b}`);
  }
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) {
      return pa[i] - pb[i];
    }
  }
  return 0;
}

export function parseSha256Digest(digest) {
  const match = SHA256_DIGEST_RE.exec(String(digest ?? "").trim());
  return match ? match[1].toLowerCase() : null;
}

export function isAllowedDownloadUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl ?? ""));
    return (
      parsed.protocol === "https:" &&
      ALLOWED_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

export function selectUpdateFromRelease(release, currentVersion) {
  if (!release || typeof release !== "object") {
    return null;
  }
  if (release.draft || release.prerelease) {
    return null;
  }
  const currentParsed = parseStableVersion(currentVersion);
  const nextParsed = parseStableVersion(release.tag_name);
  if (!currentParsed || !nextParsed) {
    return null;
  }
  if (compareStableVersions(nextParsed, currentParsed) <= 0) {
    return null;
  }
  const version = nextParsed.join(".");
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const asset =
    assets.find(a => /\.installer\.exe$/i.test(String(a?.name ?? ""))) ||
    assets.find(a => /win64.*\.exe$/i.test(String(a?.name ?? "")));
  if (!asset || !isAllowedDownloadUrl(asset.browser_download_url)) {
    return null;
  }
  const expectedSize =
    typeof asset.size === "number" && asset.size > 0 ? asset.size : 0;
  return {
    version,
    tag: String(release.tag_name),
    assetName: String(asset.name),
    downloadUrl: String(asset.browser_download_url),
    expectedSize,
    sha256: parseSha256Digest(asset.digest),
    releaseUrl: String(release.html_url || DEFAULT_RELEASES_URL),
  };
}

export function buildApplyScript() {
  return [
    "param(",
    "  [int]$ParentPid,",
    "  [string]$InstallerPath,",
    "  [string]$InstallDir,",
    "  [string]$ExePath",
    ")",
    "$ErrorActionPreference = 'Stop'",
    "$logPath = Join-Path (Split-Path -Parent $InstallerPath) 'apply-update.log'",
    "Wait-Process -Id $ParentPid -Timeout 60 -ErrorAction SilentlyContinue",
    "if (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue) {",
    "  Add-Content -LiteralPath $logPath -Value \"$(Get-Date -Format o) Timed out waiting for PID $ParentPid\" -ErrorAction SilentlyContinue",
    "  exit 0",
    "}",
    "$exitCode = 1",
    "try {",
    "  if (-not (Test-Path -LiteralPath $InstallerPath -PathType Leaf)) {",
    "    throw \"Installer not found: $InstallerPath\"",
    "  }",
    // Quote the whole switch so NSIS GetOptions keeps paths with spaces (e.g. C:\Program Files\Zenith).
    "  $argString = \"/S /PreventRebootRequired=true `\"/InstallDirectoryPath=$InstallDir`\"\"",
    "  $proc = Start-Process -FilePath $InstallerPath -ArgumentList $argString -Wait -PassThru",
    "  $exitCode = $proc.ExitCode",
    "  if ($exitCode -eq 0) {",
    "    Remove-Item -LiteralPath $InstallerPath -Force -ErrorAction SilentlyContinue",
    "  } else {",
    "    Add-Content -LiteralPath $logPath -Value \"$(Get-Date -Format o) Installer exited with code $exitCode\" -ErrorAction SilentlyContinue",
    "  }",
    "} catch {",
    "  Add-Content -LiteralPath $logPath -Value \"$(Get-Date -Format o) Update failed: $($_.Exception.Message)\" -ErrorAction SilentlyContinue",
    "} finally {",
    "  if (Test-Path -LiteralPath $ExePath -PathType Leaf) {",
    "    Start-Process -FilePath $ExePath | Out-Null",
    "  }",
    "}",
    "exit $exitCode",
    "",
  ].join("\r\n");
}

function bytesToHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

const lazy = {};
if (typeof ChromeUtils !== "undefined") {
  ChromeUtils.defineESModuleGetters(lazy, {
    clearTimeout: "resource://gre/modules/Timer.sys.mjs",
    setTimeout: "resource://gre/modules/Timer.sys.mjs",
  });
}

class ZenithUpdateServiceImpl {
  #state = {
    status: "idle",
    currentVersion: "",
    latestVersion: "",
    progress: 0,
    error: "",
    releaseUrl: DEFAULT_RELEASES_URL,
    installerPath: "",
    lastCheckTime: 0,
  };
  #listeners = new Set();
  #initialized = false;
  #timer = null;
  #checkPromise = null;
  #downloadAbort = null;
  #applying = false;
  #nativeMode = false;
  #nativeWatching = false;

  get state() {
    return {
      ...this.#state,
      currentVersion: this.currentVersion,
      lastCheckTime: this.#getIntPref(PREF_LAST_CHECK, 0),
    };
  }

  get currentVersion() {
    return this.#getStringPref(PREF_VERSION, "0.0.0");
  }

  get isEnabled() {
    return this.#getBoolPref(PREF_ENABLED, true);
  }

  get releasesUrl() {
    return this.#getStringPref(PREF_RELEASES_URL, DEFAULT_RELEASES_URL);
  }

  #getStringPref(name, fallback) {
    try {
      return Services.prefs.getStringPref(name, fallback);
    } catch {
      return fallback;
    }
  }

  #getBoolPref(name, fallback) {
    try {
      return Services.prefs.getBoolPref(name, fallback);
    } catch {
      return fallback;
    }
  }

  #getIntPref(name, fallback) {
    try {
      return Services.prefs.getIntPref(name, fallback);
    } catch {
      return fallback;
    }
  }

  #setState(patch) {
    this.#state = { ...this.#state, ...patch };
    const snapshot = this.state;
    for (const listener of this.#listeners) {
      try {
        listener(snapshot);
      } catch (err) {
        console.error("[zenith] update listener failed:", err);
      }
    }
  }

  subscribe(listener) {
    this.#listeners.add(listener);
    try {
      listener(this.state);
    } catch (err) {
      console.error("[zenith] update listener failed:", err);
    }
    return () => {
      this.#listeners.delete(listener);
    };
  }

  #getNativeServices() {
    try {
      const hasUpdateService =
        "@mozilla.org/updates/update-service;1" in Cc &&
        "@mozilla.org/updates/update-manager;1" in Cc &&
        "@mozilla.org/updates/update-checker;1" in Cc;
      if (
        !usesNativeUpdater({
          updateURL: Services.appinfo.updateURL,
          hasUpdateService,
        })
      ) {
        return null;
      }
      return {
        aus: Cc["@mozilla.org/updates/update-service;1"].getService(
          Ci.nsIApplicationUpdateService
        ),
        um: Cc["@mozilla.org/updates/update-manager;1"].getService(
          Ci.nsIUpdateManager
        ),
        checker: Cc["@mozilla.org/updates/update-checker;1"].getService(
          Ci.nsIUpdateChecker
        ),
      };
    } catch {
      return null;
    }
  }

  #syncNativeState(native) {
    const readyVer =
      native.um.readyUpdate?.displayVersion ||
      native.um.readyUpdate?.appVersion ||
      "";
    const dlVer =
      native.um.downloadingUpdate?.displayVersion ||
      native.um.downloadingUpdate?.appVersion ||
      "";
    const mapped = mapNativeUpdateState(
      native.aus.currentState,
      native.aus,
      readyVer,
      dlVer
    );
    if (mapped) {
      this.#setState(mapped);
    } else if (this.#state.status === "ready" || this.#state.status === "downloading") {
      this.#setState({ status: "idle", progress: 0 });
    }
  }

  #watchNativeState(native) {
    if (this.#nativeWatching) {
      return;
    }
    this.#nativeWatching = true;
    const step = () => {
      this.#syncNativeState(native);
      Promise.resolve(native.aus.stateTransition).then(step, () => {
        this.#nativeWatching = false;
      });
    };
    step();
  }

  init() {
    if (this.#initialized || typeof Services === "undefined") {
      return;
    }
    this.#initialized = true;
    this.#state.currentVersion = this.currentVersion;
    this.#state.releaseUrl = this.releasesUrl;
    if (Services.appinfo.OS !== "WINNT") {
      this.#setState({ status: "disabled" });
      return;
    }
    const native = this.#getNativeServices();
    if (native) {
      this.#nativeMode = true;
      Services.prefs.setBoolPref("app.update.auto", this.isEnabled);
      Services.prefs.addObserver(PREF_ENABLED, this);
      this.#watchNativeState(native);
      return;
    }
    Services.prefs.addObserver(PREF_ENABLED, this);
    this.#scheduleNextCheck(INITIAL_DELAY_MS);
  }

  observe(_subject, topic, data) {
    if (topic === "nsPref:changed" && data === PREF_ENABLED) {
      if (this.#nativeMode) {
        Services.prefs.setBoolPref("app.update.auto", this.isEnabled);
        return;
      }
      this.#scheduleNextCheck(this.isEnabled ? 2000 : null);
    }
  }

  #scheduleNextCheck(delayMs) {
    if (this.#timer !== null) {
      lazy.clearTimeout(this.#timer);
      this.#timer = null;
    }
    if (delayMs === null || !this.isEnabled) {
      return;
    }
    this.#timer = lazy.setTimeout(() => {
      this.#timer = null;
      const intervalMs = Math.max(
        300000,
        this.#getIntPref(PREF_INTERVAL_SEC, DEFAULT_INTERVAL_SEC) * 1000
      );
      const lastCheckMs = this.#getIntPref(PREF_LAST_CHECK, 0) * 1000;
      const elapsed = Date.now() - lastCheckMs;
      if (this.#state.status !== "ready" && elapsed >= intervalMs) {
        this.checkForUpdates({ manual: false });
      }
      this.#scheduleNextCheck(intervalMs);
    }, delayMs);
  }

  #getUpdatesDir() {
    const localAppData = Services.env.get("LOCALAPPDATA");
    if (localAppData) {
      return PathUtils.join(localAppData, "Zenith", "updates");
    }
    return PathUtils.join(PathUtils.tempDir, "Zenith-updates");
  }

  #getInstallerPath(version) {
    return PathUtils.join(
      this.#getUpdatesDir(),
      `zenith-${version}.installer.exe`
    );
  }

  async #computeFileSha256(filePath) {
    const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    file.initWithPath(filePath);
    const stream = Cc["@mozilla.org/network/file-input-stream;1"].createInstance(
      Ci.nsIFileInputStream
    );
    stream.init(file, -1, 0, 0);
    const hasher = Cc["@mozilla.org/security/hash;1"].createInstance(
      Ci.nsICryptoHash
    );
    hasher.init(hasher.SHA256);
    try {
      hasher.updateFromStream(stream, -1);
      const raw = hasher.finish(false);
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) {
        bytes[i] = raw.charCodeAt(i) & 0xff;
      }
      return bytesToHex(bytes);
    } finally {
      stream.close();
    }
  }

  async #cleanupOldInstallers(keepPath) {
    const dir = this.#getUpdatesDir();
    try {
      const children = await IOUtils.getChildren(dir);
      for (const child of children) {
        if (child === keepPath) {
          continue;
        }
        const name = PathUtils.filename(child);
        if (/^zenith-.*\.installer\.exe(\.part)?$/i.test(name)) {
          await IOUtils.remove(child, { ignoreAbsent: true });
        }
      }
    } catch {}
  }

  async #verifyDownloadedFile(filePath, expectedSha256) {
    if (!(await IOUtils.exists(filePath))) {
      return false;
    }
    const stat = await IOUtils.stat(filePath);
    if (stat.size < MIN_INSTALLER_BYTES) {
      return false;
    }
    if (expectedSha256) {
      const actual = await this.#computeFileSha256(filePath);
      if (actual !== expectedSha256) {
        return false;
      }
    }
    return true;
  }

  async checkForUpdates({ manual = false } = {}) {
    if (Services.appinfo.OS !== "WINNT") {
      this.#setState({ status: "disabled" });
      return this.state;
    }
    if (!manual && !this.isEnabled) {
      return this.state;
    }
    if (this.#checkPromise) {
      return this.#checkPromise;
    }
    if (this.#state.status === "downloading") {
      return this.state;
    }

    this.#checkPromise = (
      this.#nativeMode
        ? this.#runNativeCheck(manual)
        : this.#runCheck(manual)
    ).finally(() => {
      this.#checkPromise = null;
    });
    return this.#checkPromise;
  }

  async #runNativeCheck(manual) {
    const native = this.#getNativeServices();
    if (!native) {
      return this.#runCheck(manual);
    }
    this.#setState({ status: "checking", error: "", progress: 0 });
    try {
      if (!manual) {
        await native.aus.checkForBackgroundUpdates();
        this.#syncNativeState(native);
        return this.state;
      }
      const check = native.checker.checkForUpdates(
        native.checker.FOREGROUND_CHECK
      );
      const result = await check.result;
      Services.prefs.setIntPref(PREF_LAST_CHECK, Math.floor(Date.now() / 1000));
      if (!result?.succeeded) {
        throw new Error("Update check failed");
      }
      const update = await native.aus.selectUpdate(result.updates || []);
      if (!update) {
        this.#setState({
          status: "up-to-date",
          latestVersion: "",
          progress: 0,
          error: "",
        });
        return this.state;
      }
      const dlResult = await native.aus.downloadUpdate(update);
      if (dlResult !== native.aus.DOWNLOAD_SUCCESS) {
        throw new Error(`Update download failed to start (code ${dlResult})`);
      }
      this.#syncNativeState(native);
      return this.state;
    } catch (err) {
      this.#setState({
        status: "error",
        error: err?.message || String(err),
      });
      return this.state;
    }
  }

  async #runCheck(manual) {
    if (manual || this.#state.status !== "ready") {
      this.#setState({ status: "checking", error: "", progress: 0 });
    }
    const controller = new AbortController();
    const timeoutId = lazy.setTimeout(
      () => controller.abort(),
      CHECK_TIMEOUT_MS
    );
    try {
      const apiUrl = this.#getStringPref(PREF_API_URL, DEFAULT_API_URL);
      const response = await fetch(apiUrl, {
        headers: {
          Accept: "application/vnd.github+json",
          "Cache-Control": "no-cache",
        },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`GitHub returned HTTP ${response.status}`);
      }
      const release = await response.json();
      Services.prefs.setIntPref(PREF_LAST_CHECK, Math.floor(Date.now() / 1000));

      const update = selectUpdateFromRelease(release, this.currentVersion);
      if (!update) {
        this.#setState({
          status: "up-to-date",
          latestVersion: "",
          progress: 0,
          error: "",
          installerPath: "",
        });
        return this.state;
      }

      if (
        this.#state.status === "ready" &&
        this.#state.latestVersion === update.version &&
        (await this.#verifyDownloadedFile(
          this.#state.installerPath,
          update.sha256
        ))
      ) {
        return this.state;
      }

      const cachedPath = this.#getInstallerPath(update.version);
      if (await this.#verifyDownloadedFile(cachedPath, update.sha256)) {
        this.#setState({
          status: "ready",
          latestVersion: update.version,
          progress: 100,
          error: "",
          releaseUrl: update.releaseUrl,
          installerPath: cachedPath,
        });
        return this.state;
      }

      await this.#downloadUpdate(update);
      return this.state;
    } catch (err) {
      const message =
        err?.name === "AbortError"
          ? "Update check timed out"
          : err?.message || String(err);
      this.#setState({
        status: this.#state.status === "ready" ? "ready" : "error",
        error: this.#state.status === "ready" ? "" : message,
      });
      return this.state;
    } finally {
      lazy.clearTimeout(timeoutId);
    }
  }

  async #downloadUpdate(update) {
    if (this.#downloadAbort) {
      this.#downloadAbort.abort();
    }
    const controller = new AbortController();
    this.#downloadAbort = controller;

    const dir = this.#getUpdatesDir();
    await IOUtils.makeDirectory(dir, { ignoreExisting: true });
    const finalPath = this.#getInstallerPath(update.version);
    const partPath = `${finalPath}.part`;

    this.#setState({
      status: "downloading",
      latestVersion: update.version,
      progress: 0,
      error: "",
      releaseUrl: update.releaseUrl,
      installerPath: "",
    });

    try {
      const response = await fetch(update.downloadUrl, {
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        throw new Error(`Download failed (HTTP ${response.status})`);
      }
      if (!isAllowedDownloadUrl(response.url || update.downloadUrl)) {
        throw new Error("Blocked redirect to untrusted download host");
      }

      const headerLen = Number(response.headers.get("content-length")) || 0;
      const totalBytes = update.expectedSize || headerLen;
      await IOUtils.remove(partPath, { ignoreAbsent: true });

      const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      file.initWithPath(partPath);
      const outStream = Cc[
        "@mozilla.org/network/file-output-stream;1"
      ].createInstance(Ci.nsIFileOutputStream);
      outStream.init(file, 0x02 | 0x08 | 0x20, 0o600, 0);
      const binaryOut = Cc[
        "@mozilla.org/binaryoutputstream;1"
      ].createInstance(Ci.nsIBinaryOutputStream);
      binaryOut.setOutputStream(outStream);

      const hasher = Cc["@mozilla.org/security/hash;1"].createInstance(
        Ci.nsICryptoHash
      );
      hasher.init(hasher.SHA256);

      let received = 0;
      let lastPct = -1;
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          for (let offset = 0; offset < value.byteLength; offset += DOWNLOAD_CHUNK_BYTES) {
            const slice = value.subarray(offset, offset + DOWNLOAD_CHUNK_BYTES);
            binaryOut.writeByteArray(slice);
            hasher.update(slice, slice.length);
          }
          received += value.byteLength;
          if (totalBytes > 0) {
            const pct = Math.min(99, Math.floor((received / totalBytes) * 100));
            if (pct !== lastPct) {
              lastPct = pct;
              this.#setState({ progress: pct });
            }
          }
        }
      } finally {
        binaryOut.close();
        outStream.close();
      }

      if (received < MIN_INSTALLER_BYTES) {
        throw new Error("Downloaded installer is unexpectedly small");
      }
      if (update.sha256) {
        const raw = hasher.finish(false);
        const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) {
          bytes[i] = raw.charCodeAt(i) & 0xff;
        }
        const actual = bytesToHex(bytes);
        if (actual !== update.sha256) {
          throw new Error("Installer checksum verification failed");
        }
      }

      await IOUtils.move(partPath, finalPath);
      await this.#cleanupOldInstallers(finalPath);
      this.#setState({
        status: "ready",
        progress: 100,
        error: "",
        installerPath: finalPath,
      });
    } catch (err) {
      await IOUtils.remove(partPath, { ignoreAbsent: true }).catch(() => {});
      if (err?.name === "AbortError") {
        return;
      }
      this.#setState({
        status: "error",
        progress: 0,
        error: err?.message || String(err),
        installerPath: "",
      });
    } finally {
      if (this.#downloadAbort === controller) {
        this.#downloadAbort = null;
      }
    }
  }

  async restartToUpdate() {
    if (this.#applying || this.#state.status !== "ready") {
      return false;
    }
    if (this.#nativeMode) {
      this.#applying = true;
      Services.prefs.setBoolPref("browser.sessionstore.resume_session_once", true);
      Services.startup.quit(
        Ci.nsIAppStartup.eAttemptQuit | Ci.nsIAppStartup.eRestart
      );
      return true;
    }
    const installerPath = this.#state.installerPath;
    if (!installerPath || !(await IOUtils.exists(installerPath))) {
      this.#setState({
        status: "error",
        installerPath: "",
        error: "Downloaded installer is missing",
      });
      return false;
    }

    this.#applying = true;
    try {
      const exePath = Services.dirsvc.get("XREExeF", Ci.nsIFile).path;
      const installDir = PathUtils.parent(exePath);
      const updatesDir = this.#getUpdatesDir();
      await IOUtils.makeDirectory(updatesDir, { ignoreExisting: true });
      const scriptPath = PathUtils.join(updatesDir, "apply-update.ps1");
      await IOUtils.writeUTF8(scriptPath, buildApplyScript());

      const systemRoot = Services.env.get("SystemRoot") || "C:\\Windows";
      const powershellPath = PathUtils.join(
        systemRoot,
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe"
      );

      const psFile = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      psFile.initWithPath(powershellPath);
      const proc = Cc["@mozilla.org/process/util;1"].createInstance(
        Ci.nsIProcess
      );
      proc.init(psFile);
      proc.startHidden = true;
      const psArgs = [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-WindowStyle",
        "Hidden",
        "-File",
        scriptPath,
        "-ParentPid",
        String(Services.appinfo.processID),
        "-InstallerPath",
        installerPath,
        "-InstallDir",
        installDir,
        "-ExePath",
        exePath,
      ];
      proc.runw(false, psArgs, psArgs.length);

      Services.prefs.setBoolPref("browser.sessionstore.resume_session_once", true);
      Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);
      return true;
    } catch (err) {
      this.#applying = false;
      this.#setState({
        status: "error",
        error: err?.message || String(err),
      });
      return false;
    }
  }
}

export const ZenithUpdateService = new ZenithUpdateServiceImpl();
