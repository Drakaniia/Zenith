import assert from "node:assert/strict";
import test from "node:test";
import { displayLocation, webDestination } from "./gecko-url.ts";

test("approve and canonicalize explicit HTTP(S) destinations only", () => {
  assert.equal(webDestination(" HTTPS://BÜCHER.example:443/a/../b?q=2#top "), "https://xn--bcher-kva.example/b?q=2#top");
  assert.equal(webDestination("http://[::1]:8000"), "http://[::1]:8000/");
  assert.equal(webDestination("https://example.org/%20?q=@host"), "https://example.org/%20?q=@host");
});

test("reject privileged, inheriting, nested, relative, ambiguous, or credentialed URLs", () => {
  for (const input of ["", "two words", "example.org", "//example.org", "/path", "about:blank", "about:config",
    "chrome://browser/content/browser.xhtml", "resource://gre/modules/Services.sys.mjs", "file:///C:/secret",
    "javascript:void(0)", "data:text/html,hello", "blob:https://example.org/abc", "view-source:https://example.org/",
    "jar:https://example.org/a.jar!/x", "moz-extension://id/page", "ftp://example.org", " https:/example.org",
    "https:///example.org", "http:\\\\example.org", "https://good.example\\@bad.example/", "http://user:p@site",
    "https://@site", "https://a.example\n.evil", "\thttps://a.example", "https://site/\u202espoof",
    "https://", "https://[::1", "https://site:99999", "https://a b"]) {
    assert.equal(webDestination(input), null, JSON.stringify(input));
  }
});

test("display is independent of permission to navigate and doesn't disclose credentials or active payloads", () => {
  assert.equal(displayLocation("https://name:password@example.org/p?q=1#f"), "https://example.org/p?q=1#f");
  assert.equal(displayLocation("about:neterror?e=dnsNotFound"), "about:neterror");
  assert.equal(displayLocation("data:text/html,private"), "data:");
  assert.equal(displayLocation("not a URI"), "");
});
