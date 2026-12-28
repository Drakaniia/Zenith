import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error -- plain ES module without type declarations
import {
  FILES,
  compareVersions,
  currentVersions,
  nextVersion,
  readVersion,
  setVersion,
} from "./release.mjs";

test("versions bump and compare like semver", () => {
  assert.equal(nextVersion("0.1.0", "patch"), "0.1.1");
  assert.equal(nextVersion("0.1.9", "minor"), "0.2.0");
  assert.equal(nextVersion("0.9.3", "major"), "1.0.0");
  assert.equal(nextVersion("0.1.0", "v0.2.0"), "0.2.0");
  assert.equal(nextVersion("1.0.0-beta.1", "patch"), "1.0.0");
  assert.equal(nextVersion("1.0.0", "1.1.0-rc.1"), "1.1.0-rc.1");
  assert.throws(() => nextVersion("0.2.0", "0.2.0"), /not newer/);
  assert.throws(() => nextVersion("0.2.0", "0.1.5"), /not newer/);
  assert.throws(() => nextVersion("0.2.0", "banana"), /not a version/);
  assert.ok(compareVersions("1.0.0-rc.1", "1.0.0") < 0);
  assert.ok(compareVersions("1.10.0", "1.9.0") > 0);
});

test("only the app version is rewritten in each file", () => {
  const [branding] = FILES.map((f: { pattern: RegExp }) => f.pattern);
  const brandingText =
    'pref("zenith.app.version", "0.1.0");\npref("app.update.interval", 86400);\n';
  const brandingOut = setVersion(brandingText, branding, "0.2.0");
  assert.equal(readVersion(brandingOut, branding), "0.2.0");
  assert.ok(brandingOut.includes('pref("app.update.interval", 86400);'));
  assert.throws(() => setVersion("", branding, "1.0.0"), /could not find/);
});

test("the repository files agree on one version", () => {
  const versions = Object.values(currentVersions());
  assert.equal(new Set(versions).size, 1, JSON.stringify(currentVersions()));
});
