import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildUpdateXml,
  escapeXml,
  isAllowedMarUrl,
  parseApplicationIni,
} from "./mar-update.mjs";

const SAMPLE_INI = `[App]
Vendor=Mozilla
Name=Zenith
Version=162.0.3
BuildID=20261228103000

[Gecko]
MinVersion=162.0.3
MaxVersion=162.0.3
`;

const SHA512 = "a".repeat(128);

test("parses application.ini appVersion, platformVersion, and buildID", () => {
  assert.deepEqual(parseApplicationIni(SAMPLE_INI), {
    appVersion: "162.0.3",
    platformVersion: "162.0.3",
    buildID: "20261228103000",
  });
  assert.throws(() => parseApplicationIni("[App]\nVersion=162.0.3\n"));
});

test("builds valid escaped update.xml and rejects untrusted URLs or bad hashes", () => {
  assert.equal(escapeXml('a&b"c<d>e'), "a&amp;b&quot;c&lt;d&gt;e");
  assert.equal(
    isAllowedMarUrl("https://github.com/Drakaniia/Zenith/releases/download/v0.9.0/a.mar"),
    true,
  );
  assert.equal(isAllowedMarUrl("http://github.com/a.mar"), false);
  assert.equal(isAllowedMarUrl("https://evil.example/a.mar"), false);

  const xml = buildUpdateXml({
    displayVersion: "0.9.0",
    appVersion: "162.0.3",
    platformVersion: "162.0.3",
    buildID: "20261228103000",
    detailsURL: "https://github.com/Drakaniia/Zenith/releases/tag/v0.9.0",
    marUrl:
      "https://github.com/Drakaniia/Zenith/releases/download/v0.9.0/zenith-0.9.0.en-US.win64.complete.mar",
    sha512: SHA512.toUpperCase(),
    size: 123456,
  });
  assert.match(xml, /displayVersion="0\.9\.0"/);
  assert.match(xml, /appVersion="162\.0\.3"/);
  assert.match(xml, /buildID="20261228103000"/);
  assert.match(xml, new RegExp(`hashFunction="SHA512" hashValue="${SHA512}" size="123456"`));

  assert.throws(() =>
    buildUpdateXml({
      displayVersion: "0.9.0",
      appVersion: "162.0.3",
      buildID: "20261228103000",
      detailsURL: "https://github.com/Drakaniia/Zenith/releases/tag/v0.9.0",
      marUrl: "https://evil.example/a.mar",
      sha512: SHA512,
      size: 100,
    }),
  );
  assert.throws(() =>
    buildUpdateXml({
      displayVersion: "0.9.0",
      appVersion: "162.0.3",
      buildID: "20261228103000",
      detailsURL: "https://github.com/Drakaniia/Zenith/releases/tag/v0.9.0",
      marUrl: "https://github.com/Drakaniia/Zenith/releases/download/v0.9.0/a.mar",
      sha512: "short",
      size: 100,
    }),
  );
});
