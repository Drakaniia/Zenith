import assert from "node:assert/strict";
import { test } from "node:test";
import { translationUrl } from "./translation.ts";

test("selected text stays one parameter even when it looks like a URL", () => {
  const text = "日本語 &tl=it#fragment\nhttps://example.org/?q=a+b";
  const url = new URL(translationUrl(text, "pt-BR"));
  assert.equal(url.origin, "https://translate.google.com");
  assert.equal(url.searchParams.get("text"), text);
  assert.deepEqual(url.searchParams.getAll("tl"), ["pt"]);
  assert.equal(url.hash, "");
});
