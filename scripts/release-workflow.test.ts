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

test('Firefox package bundles zenith-helper and downloads media tools on demand', () => {
  const companionBuildIdx = packageScript.indexOf('apps\\companion\\Cargo.toml');
  const firefoxBuildIdx = packageScript.indexOf("'build.ps1'");
  const machPackageIdx = packageScript.indexOf("'run-mach.ps1') package");

  assert.ok(companionBuildIdx !== -1 && companionBuildIdx < firefoxBuildIdx);
  assert.ok(firefoxBuildIdx < machPackageIdx);
  assert.doesNotMatch(packageScript, /Copy-Item[^\n]*zenith-helper\.exe/);
  assert.doesNotMatch(packageScript, /media-tools\\stage\.ps1/);
  assert.match(packageManifestPatch, /@BINPATH@\/zenith-helper@BIN_SUFFIX@/);
  assert.doesNotMatch(packageManifestPatch, /@RESPATH@\/media-tools\/\*/);
  assert.match(mediaToolsStageScript, /windows-x64\.json/);
  assert.match(releaseWorkflow, /full-build:\s*\$\{\{\s*inputs\.full_build == true\s*\}\}/);
  assert.match(releaseWorkflow, /gh workflow run release\.yml --ref main -f tag="\$TAG"/);
  assert.match(windowsBuildWorkflow, /timeout-minutes:\s*360/);
});

test('upstream Firefox sync pins a release tag, invalidates CI cache, and auto-releases on merge', () => {
  const upstream = JSON.parse(
    readFileSync(new URL('../apps/desktop/firefox/upstream.json', import.meta.url), 'utf8'),
  ) as { version: string; tag: string };
  const bootstrapScript = readFileSync(new URL('../apps/desktop/firefox/bootstrap.ps1', import.meta.url), 'utf8');
  const syncWorkflow = readFileSync(new URL('../.github/workflows/sync-upstream.yml', import.meta.url), 'utf8');
  const autoReleaseWorkflow = readFileSync(
    new URL('../.github/workflows/auto-release-upstream.yml', import.meta.url),
    'utf8',
  );

  assert.equal(upstream.tag, `FIREFOX_${upstream.version.replaceAll('.', '_')}_RELEASE`);
  assert.match(bootstrapScript, /upstream\.json/);
  assert.match(windowsBuildWorkflow, /upstream\.json/);
  assert.match(windowsBuildWorkflow, /key: firefox-engine-\$\{\{ runner\.os \}\}-\$\{\{ steps\.upstream\.outputs\.ref \}\}/);
  assert.match(syncWorkflow, /cron:\s*"0 5 \* \* \*"/);
  assert.match(syncWorkflow, /pull-requests:\s*write/);
  assert.match(syncWorkflow, /gh pr create/);
  assert.match(syncWorkflow, /gh issue create/);
  assert.match(autoReleaseWorkflow, /apps\/desktop\/firefox\/upstream\.json/);
  assert.match(autoReleaseWorkflow, /node scripts\/release\.mjs --check/);
  assert.match(autoReleaseWorkflow, /gh workflow run release\.yml/);
});
