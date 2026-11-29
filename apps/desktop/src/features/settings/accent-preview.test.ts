import assert from "node:assert/strict";
import test from "node:test";
import { accentPreview } from "./accent-preview.svelte.ts";

test("previews are isolated by space and never change the persisted color", () => {
  const home = Object.freeze({ id: "home", color: "#223344" });
  const work = Object.freeze({ id: "work", color: "#445566" });

  accentPreview.set(home.id, "#abcdef");
  assert.equal(accentPreview.colorFor(home), "#abcdef");
  assert.equal(accentPreview.colorFor(work), work.color);

  accentPreview.set(work.id, "#fedcba");
  accentPreview.set(home.id, "#123456");
  assert.equal(accentPreview.colorFor(home), "#123456");
  accentPreview.clear(home.id);
  assert.equal(accentPreview.colorFor(home), home.color);
  assert.equal(accentPreview.colorFor(work), "#fedcba");
  accentPreview.clear(work.id);
  assert.equal(accentPreview.colorFor(work), work.color);
});

test("no space uses the default window accent", () => {
  assert.equal(accentPreview.colorFor(null), "#8b7cf6");
  assert.equal(accentPreview.colorFor(undefined), "#8b7cf6");
});
