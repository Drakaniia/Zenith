import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const releaseWorkflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
const windowsBuildWorkflow = readFileSync(new URL('../.github/workflows/windows-release-build.yml', import.meta.url), 'utf8');

test('releases build the Windows Firefox package on GitHub-hosted runners only', () => {
  assert.match(windowsBuildWorkflow, /runs-on: windows-latest/);
  assert.doesNotMatch(releaseWorkflow + windowsBuildWorkflow, /self-hosted/);
  assert.match(releaseWorkflow, /node scripts\/release\.mjs --check/);
  assert.match(releaseWorkflow, /windows-release-build\.yml/);
  assert.match(windowsBuildWorkflow, /apps\/desktop\/firefox\/package\.ps1/);
  assert.match(releaseWorkflow, /gh "\$\{args\[@\]\}"/);
});
