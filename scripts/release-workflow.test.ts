import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');

test('releases build the CEF installer on GitHub-hosted runners only', () => {
  assert.match(workflow, /runs-on: windows-latest/);
  assert.doesNotMatch(workflow, /self-hosted/);
  assert.match(workflow, /node scripts\/release\.mjs --check[\s\S]*package-nsis\.ps1[\s\S]*gh @createArgs/);
});
