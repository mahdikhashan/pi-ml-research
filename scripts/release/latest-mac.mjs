#!/usr/bin/env node
// Write `latest-mac.yml` (electron-builder's update-info format) for a built mac zip.
//
//   node scripts/release/latest-mac.mjs --version 0.4.0 --zip release/pi-ml-research-0.4.0-arm64-mac.zip \
//        [--out release/latest-mac.yml] [--release-date 2026-01-01T00:00:00.000Z]
//
// Output:
//   version: 0.4.0
//   files:
//     - url: pi-ml-research-0.4.0-arm64-mac.zip
//       sha512: <base64 SHA-512 of the zip>
//       size: <bytes>
//   path: pi-ml-research-0.4.0-arm64-mac.zip
//   sha512: <same>
//   releaseDate: '<ISO 8601>'
//
// `url` and `path` are file names relative to the release's download folder
// (https://github.com/<owner>/<repo>/releases/download/v<version>/).
import { createHash } from "node:crypto";
import { createReadStream, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { argValue, BUILD_VERSION } from "./lib.mjs";

const argv = process.argv.slice(2);
const version = argValue(argv, "--version");
const zip = argValue(argv, "--zip");
if (!version || !BUILD_VERSION.test(version) || !zip) {
  console.error("usage: latest-mac.mjs --version X.Y.Z --zip <file.zip> [--out latest-mac.yml] [--release-date ISO]");
  process.exit(2);
}
const out = argValue(argv, "--out") ?? join(dirname(zip), "latest-mac.yml");
const releaseDate = argValue(argv, "--release-date") ?? new Date().toISOString();

const sha512 = await new Promise((resolve, reject) => {
  const hash = createHash("sha512");
  createReadStream(zip)
    .on("data", (d) => hash.update(d))
    .on("error", reject)
    .on("end", () => resolve(hash.digest("base64")));
});
const size = statSync(zip).size;
const name = basename(zip);

const yml = [
  `version: ${version}`,
  "files:",
  `  - url: ${name}`,
  `    sha512: ${sha512}`,
  `    size: ${size}`,
  `path: ${name}`,
  `sha512: ${sha512}`,
  `releaseDate: '${releaseDate}'`,
  "",
].join("\n");
writeFileSync(out, yml);
console.log(`wrote ${out}`);
