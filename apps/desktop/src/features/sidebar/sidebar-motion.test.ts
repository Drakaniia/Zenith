import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { sidebarMotion } from './sidebar-motion.ts';

function fixture(t: TestContext, reduced = false) {
  function replace(name: string, value: unknown) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : Reflect.deleteProperty(globalThis, name));
  }
  replace('matchMedia', () => ({ matches: reduced }));
  replace('document', { hidden: false });
  replace('getComputedStyle', () => ({ opacity: '0.4' }));
  const commits: string[] = [];
  const calls: { frames: Keyframe[]; options: KeyframeAnimationOptions; animation: Animation }[] = [];
  const cancelled: Animation[] = [];
  const node = {
    animate(frames: Keyframe[], options: KeyframeAnimationOptions) {
      const animation = { cancel() { cancelled.push(animation); }, onfinish: null } as unknown as Animation;
      calls.push({ frames, options, animation });
      return animation;
    },
  } as unknown as HTMLElement;
  return {
    motion: sidebarMotion<string>(node, 'single', (mode) => commits.push(mode)),
    calls, cancelled, commits,
    finish(index: number) {
      const a = calls[index].animation;
      a.onfinish?.call(a, {} as AnimationPlaybackEvent);
    },
  };
}

test('Alt+B switches once at zero opacity and fades in without moving or cloning individual icons', (t) => {
  const f = fixture(t);
  f.motion.update('collapsed');
  assert.deepEqual(f.commits, []);
  assert.deepEqual(f.calls[0].frames, [{ opacity: 1 }, { opacity: 0 }]);
  assert.equal(f.calls[0].options.fill, 'forwards');
  f.finish(0);
  assert.deepEqual(f.commits, ['collapsed']);
  assert.deepEqual(f.calls[1].frames, [{ opacity: 0 }, { opacity: 1 }]);
  assert.equal(f.calls[1].options.fill, 'backwards');
  f.finish(1);
  f.motion.update('collapsed');
  assert.equal(f.calls.length, 2);
});

test('reversing during fade-out restores the visible layout without a swap', (t) => {
  const f = fixture(t);
  f.motion.update('collapsed');
  f.motion.update('single');
  f.finish(0);
  assert.deepEqual(f.commits, []);
  assert.equal(f.cancelled.length, 1);
  assert.deepEqual(f.calls[1].frames, [{ opacity: 0.4 }, { opacity: 1 }]);
});

test('reversing during fade-in starts at the painted opacity', (t) => {
  const f = fixture(t);
  f.motion.update('collapsed');
  f.finish(0);
  f.motion.update('multiple');
  assert.deepEqual(f.calls[2].frames, [{ opacity: 0.4 }, { opacity: 0 }]);
  f.finish(2);
  assert.deepEqual(f.commits, ['collapsed', 'multiple']);
});

test('destroy cancels the pending layout change', (t) => {
  const f = fixture(t);
  f.motion.update('collapsed');
  f.motion.destroy();
  f.finish(0);
  assert.deepEqual(f.commits, []);
  assert.equal(f.cancelled.length, 1);
});

test('reduced motion changes layout immediately', (t) => {
  const f = fixture(t, true);
  f.motion.update('collapsed');
  assert.deepEqual(f.commits, ['collapsed']);
  assert.equal(f.calls.length, 0);
});
