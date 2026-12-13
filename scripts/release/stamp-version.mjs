#!/usr/bin/env node
// Write a release version into the manifests, for the build only (CI never commits the result):
//   ui/package.json (the app's version: Electron's app.getVersion()), agent/package.json,
//   backend/python/pyproject.toml ([project] version).
//
//   node scripts/release/stamp-version.mjs 0.4.0
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SEMVER } from "./lib.mjs";

const version = process.argv[2];
const canary = /^(.*)-canary\.(\d+)$/.exec(version ?? "");
if (!version || !SEMVER.test(canary ? canary[1] : version)) {
  console.error("usage: stamp-version.mjs X.Y.Z[-canary.N]");
  process.exit(2);
}
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

for (const rel of ["ui/package.json", "agent/package.json"]) {
  const file = join(root, rel);
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  pkg.version = version;
  writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n");
}

// pyproject.toml: only the `version = "..."` line of the [project] table.
const pyproject = join(root, "backend/python/pyproject.toml");
const lines = readFileSync(pyproject, "utf8").split("\n");
let table = null;
let stamped = false;
for (let i = 0; i < lines.length; i++) {
  const header = /^\s*\[([^\]]+)\]\s*$/.exec(lines[i]);
  if (header) table = header[1].trim();
  else if (table === "project" && /^version\s*=/.test(lines[i])) {
    // Python spells a prerelease differently (PEP 440)
    lines[i] = `version = "${canary ? `${canary[1]}.dev${canary[2]}` : version}"`;
    stamped = true;
    break;
  }
}
if (!stamped) {
  console.error(`stamp-version: no [project] version in ${pyproject}`);
  process.exit(1);
}
writeFileSync(pyproject, lines.join("\n"));
console.log(`stamped version ${version}`);
