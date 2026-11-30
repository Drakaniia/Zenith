import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const updater = readFileSync(new URL('../apps/desktop/src-tauri/src/updates/mod.rs', import.meta.url), 'utf8');
const bash = process.platform === 'win32'
  ? resolve(spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout.trim(), '../../../bin/bash.exe')
  : 'bash';

// Exercise the actual inline commands. Never provide a token, contact GitHub,
// sign anything or even invoke gh: a shell function captures its argument list.
function block(name: string) {
  const step = workflow.split(`      - name: ${name}\n`)[1]?.split('\n      - ')[0];
  const script = step?.split('        run: |\n')[1];
  assert.ok(script, `Missing workflow step ${name}`);
  return script.trimEnd().split('\n').map(line => line.slice(10)).join('\n');
}
function run(script: string, env: Record<string, string>) {
  const result = spawnSync(bash, ['--noprofile', '--norc', '-eu', '-o', 'pipefail', '-c', script], {
    encoding: 'utf8', env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env },
  });
  assert.ifError(result.error);
  return result;
}

test('release preflight rejects non-version refs', () => {
  const script = block('Require a version tag');
  for (const [TAG, expected] of [
    ['v1.2.3', 0], ['v1.2.3-preview.1', 0],
    ['refs/heads/main', 1], ['v1.2.3;whoami', 1],
  ] as const) assert.equal(run(script, { TAG }).status, expected);
  assert.match(workflow, /node scripts\/release\.mjs --check "\$TAG"/);
});

test('only a source-built, smoke-tested Gecko setup crosses the job boundary', () => {
  const build = workflow.split('\n  build:\n')[1].split('\n  publish:\n')[0];
  assert.match(build, /runs-on: \[self-hosted, windows, x64, gecko-builder\]/);
  assert.ok(Number(build.match(/timeout-minutes: (\d+)/)?.[1]) > 360);
  assert.match(build, /run: pnpm gecko:build[\s\S]*run: pnpm gecko:package[\s\S]*actions\/upload-artifact/);
  assert.match(build, /path: \.gecko-work\/installers\/\$\{\{ needs.preflight.outputs.setup \}\}/);
  assert.doesNotMatch(build, /secrets\.|contents: write|gecko:dev|package-nsis|export-cef/);
  const commands = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts;
  assert.match(commands['gecko:package'], /gecko:smoke:source.*&&.*package_windows\.py/);
  assert.match(commands['gecko:smoke:source'], /smoke\.py --source-build/);
});

test('publication requires intact transferred bytes and verifies signature when configured', () => {
  const publish = workflow.split('\n  publish:\n')[1];
  assert.match(publish, /sha256sum --strict --check -[\s\S]*minisign -S[\s\S]*minisign -V[\s\S]*gh release create/);
  assert.doesNotMatch(publish, /continue-on-error|if: always\(\)/);
  const publicKey = Buffer.from(updater.match(/const PUBKEY_B64: &str = "([^"]+)"/)![1], 'base64').toString().trim().split('\n').pop();
  assert.equal(publish.match(/PUBLIC_KEY: (\S+)/)?.[1], publicKey);
  const sign = block('Sign and verify the offline installer when configured');
  // Missing both secrets skips signing cleanly.
  const unsigned = run('minisign() { exit 77; }\n' + sign, { TAURI_SIGNING_PRIVATE_KEY: '', TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '' });
  assert.equal(unsigned.status, 0);
  // Half-configured secrets fail without reaching the signer.
  for (const env of [{ TAURI_SIGNING_PRIVATE_KEY: 'unused', TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '' }, { TAURI_SIGNING_PRIVATE_KEY: '', TAURI_SIGNING_PRIVATE_KEY_PASSWORD: 'unused' }]) {
    const result = run('minisign() { exit 77; }\n' + sign, env);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Missing (signing key|password)/);
  }
});

test('stable and preview releases leave both legacy updater endpoints untouched', () => {
  const publish = block('Publish the verified Gecko setup');
  for (const TAG of ['v1.2.3', 'v1.2.3-preview.1']) {
    const SETUP = `ZenithGecko_${TAG.slice(1)}_x64-setup.exe`;
    const { status, stdout } = run('gh() { printf "%s\\n" "$@"; }\n' + publish, { TAG, SETUP });
    assert.equal(status, 0);
    const args = stdout.trimEnd().split('\n');
    assert.deepEqual(args.slice(0, args.indexOf('--title')), [
      'release', 'create', TAG, SETUP, '--verify-tag', '--latest=false', ...(TAG.includes('-') ? ['--prerelease'] : []),
    ]);
    assert.doesNotMatch(stdout, /latest\.json|preview\.json|Zenith(?:Preview)?Setup\.exe/);
  }
  assert.doesNotMatch(workflow, /gh release (?:edit|upload|delete)|--clobber/);
});
