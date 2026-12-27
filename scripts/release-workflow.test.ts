import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const releaseWorkflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
const windowsBuildWorkflow = readFileSync(new URL('../.github/workflows/windows-release-build.yml', import.meta.url), 'utf8');
const packageScript = readFileSync(new URL('../apps/desktop/firefox/package.ps1', import.meta.url), 'utf8');
const packageManifestPatch = readFileSync(
  new URL('../apps/desktop/firefox/patches/0005-zenith-package-manifest.patch', import.meta.url),
  'utf8',
);
const mediaToolsStageScript = readFileSync(
  new URL('../apps/desktop/scripts/media-tools/stage.ps1', import.meta.url),
  'utf8',
);

test('releases build the Windows Firefox package on GitHub-hosted runners only', () => {
  assert.match(windowsBuildWorkflow, /runs-on: windows-latest/);
  assert.doesNotMatch(releaseWorkflow + windowsBuildWorkflow, /self-hosted/);
  assert.match(releaseWorkflow, /node scripts\/release\.mjs --check/);
  assert.match(releaseWorkflow, /windows-release-build\.yml/);
  assert.match(windowsBuildWorkflow, /apps\/desktop\/firefox\/package\.ps1/);
  assert.match(releaseWorkflow, /gh "\$\{args\[@\]\}"/);
});

test('Firefox package bundles zenith-helper and pinned media tools instead of shipping a loose helper', () => {
  const companionBuildIdx = packageScript.indexOf('apps\\companion\\Cargo.toml');
  const firefoxBuildIdx = packageScript.indexOf("'build.ps1'");
  const stageMediaIdx = packageScript.indexOf('apps\\desktop\\scripts\\media-tools\\stage.ps1');
  const machPackageIdx = packageScript.indexOf("'run-mach.ps1') package");

  assert.ok(companionBuildIdx !== -1 && companionBuildIdx < firefoxBuildIdx);
  assert.ok(firefoxBuildIdx < stageMediaIdx && stageMediaIdx < machPackageIdx);
  assert.doesNotMatch(packageScript, /Copy-Item[^\n]*zenith-helper\.exe/);
  assert.match(packageManifestPatch, /@BINPATH@\/zenith-helper@BIN_SUFFIX@/);
  assert.match(packageManifestPatch, /@RESPATH@\/media-tools\/\*/);
  assert.match(mediaToolsStageScript, /windows-x64\.json/);
});
