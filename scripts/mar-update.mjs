#!/usr/bin/env node
// Builds Firefox's update.xml manifest for a signed complete MAR file.
//   node scripts/mar-update.mjs --mar <file.mar> --app-ini <application.ini> \
//     --url <https://.../file.mar> --display-version <0.9.0> \
//     --details-url <https://.../releases/tag/v0.9.0> --out <update.xml>
import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const ALLOWED_MAR_HOSTS = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "drakaniia.github.io",
]);

export function parseApplicationIni(text) {
  let section = "";
  const out = {};
  for (const rawLine of String(text ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;
    const sec = /^\[(.+)\]$/.exec(line);
    if (sec) {
      section = sec[1].trim();
      continue;
    }
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    if (section === "App" && (key === "Version" || key === "BuildID")) {
      out[key] = val;
    } else if (section === "Gecko" && key === "MinVersion") {
      out.PlatformVersion = val;
    }
  }
  if (!out.Version || !/^\d{14}$/.test(out.BuildID ?? "")) {
    throw new Error(
      `application.ini missing valid App.Version (${out.Version}) or 14-digit App.BuildID (${out.BuildID})`,
    );
  }
  return {
    appVersion: out.Version,
    platformVersion: out.PlatformVersion || out.Version,
    buildID: out.BuildID,
  };
}

export function isAllowedMarUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl ?? ""));
    return (
      parsed.protocol === "https:" &&
      ALLOWED_MAR_HOSTS.has(parsed.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

export function escapeXml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function buildUpdateXml({
  displayVersion,
  appVersion,
  platformVersion,
  buildID,
  detailsURL,
  marUrl,
  sha512,
  size,
  type = "minor",
}) {
  if (!displayVersion || !appVersion || !/^\d{14}$/.test(buildID)) {
    throw new Error("Invalid version or buildID for update.xml");
  }
  if (!isAllowedMarUrl(marUrl)) {
    throw new Error(`Refusing untrusted MAR URL: ${marUrl}`);
  }
  if (!/^[0-9a-f]{128}$/i.test(sha512)) {
    throw new Error("Invalid SHA-512 digest for MAR");
  }
  if (!Number.isInteger(size) || size <= 0) {
    throw new Error(`Invalid MAR size: ${size}`);
  }
  const pv = platformVersion || appVersion;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<updates>",
    `  <update type="${escapeXml(type)}" displayVersion="${escapeXml(displayVersion)}" appVersion="${escapeXml(appVersion)}" platformVersion="${escapeXml(pv)}" buildID="${escapeXml(buildID)}" detailsURL="${escapeXml(detailsURL)}">`,
    `    <patch type="complete" URL="${escapeXml(marUrl)}" hashFunction="SHA512" hashValue="${sha512.toLowerCase()}" size="${size}"/>`,
    "  </update>",
    "</updates>",
    "",
  ].join("\n");
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--") || i + 1 >= argv.length) {
      throw new Error(`Invalid argument: ${arg}`);
    }
    opts[arg.slice(2)] = argv[++i];
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  for (const req of ["mar", "app-ini", "url", "display-version", "out"]) {
    if (!opts[req]) throw new Error(`Missing --${req}`);
  }
  const ini = parseApplicationIni(readFileSync(opts["app-ini"], "utf8"));
  const marBytes = readFileSync(opts.mar);
  const sha512 = createHash("sha512").update(marBytes).digest("hex");
  const size = statSync(opts.mar).size;
  const detailsURL =
    opts["details-url"] ||
    `https://github.com/Drakaniia/Zenith/releases/tag/v${opts["display-version"]}`;
  const xml = buildUpdateXml({
    displayVersion: opts["display-version"],
    appVersion: ini.appVersion,
    platformVersion: ini.platformVersion,
    buildID: ini.buildID,
    detailsURL,
    marUrl: opts.url,
    sha512,
    size,
  });
  writeFileSync(opts.out, xml, "utf8");
  console.log(`Wrote ${opts.out} (${size} bytes, buildID ${ini.buildID})`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
