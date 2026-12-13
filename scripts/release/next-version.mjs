#!/usr/bin/env node
// Print the next release version, computed from Conventional Commits since the last `vX.Y.Z` tag.
//
//   node scripts/release/next-version.mjs                 # 0.4.0   (prints nothing if no release is due)
//   node scripts/release/next-version.mjs --json          # {"version":"0.4.0","previous":"0.3.2","bump":"minor","commits":5}
//   node scripts/release/next-version.mjs --release-as 1.0.0   # force a version (must be greater than the last)
//   node scripts/release/next-version.mjs --canary 12     # 0.4.0-canary.12 (the dev branch)
//
// Options: --ref <git ref> (default HEAD), --cwd <repo dir>.
// `version` is null (and plain output is empty) when there are no commits since the last tag.
// Rules: docs/releasing.md.
import { argValue, nextRelease } from "./lib.mjs";

const argv = process.argv.slice(2);
try {
  const result = nextRelease({
    ref: argValue(argv, "--ref") ?? "HEAD",
    cwd: argValue(argv, "--cwd"),
    releaseAs: argValue(argv, "--release-as") || process.env.RELEASE_AS || undefined,
    canary: argValue(argv, "--canary"),
  });
  if (argv.includes("--json")) console.log(JSON.stringify(result));
  else if (result.version) console.log(result.version);
} catch (err) {
  console.error(`next-version: ${err.message}`);
  process.exit(1);
}
