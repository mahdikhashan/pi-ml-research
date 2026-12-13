#!/usr/bin/env node
// Release notes (Markdown) from the commits since the last `vX.Y.Z` tag.
//
//   node scripts/release/notes.mjs                    # to stdout
//   node scripts/release/notes.mjs --out release/release-notes.md
//
// Options: --from <ref> (default: last tag; all history if none), --to <ref> (default HEAD), --cwd <dir>.
// Groups: ## Features (feat), ## Fixes (fix), ## Other changes (everything else). Empty groups are
// dropped; the `type(scope):` prefix is stripped and the first letter capitalised; release
// bookkeeping commits (chore(release), merge commits) are left out. Breaking changes are marked.
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { argValue, commitsSince, isNoise, lastTag } from "./lib.mjs";

const argv = process.argv.slice(2);
const cwd = argValue(argv, "--cwd");
const to = argValue(argv, "--to") ?? "HEAD";
// a canary's notes are everything since the last stable release, wherever its tag is
const from = argValue(argv, "--from") ?? lastTag(to, cwd, (process.env.VERSION ?? "").includes("-canary."));

const groups = [
  { title: "Features", match: (c) => c.type === "feat", items: [] },
  { title: "Fixes", match: (c) => c.type === "fix", items: [] },
  { title: "Other changes", match: () => true, items: [] },
];

for (const c of commitsSince(from, to, cwd)) {
  if (isNoise(c)) continue;
  const text = c.subject.charAt(0).toUpperCase() + c.subject.slice(1);
  const line = `- ${c.breaking ? "**Breaking:** " : ""}${text}`;
  groups.find((g) => g.match(c)).items.push(line);
}

const sections = groups.filter((g) => g.items.length).map((g) => `## ${g.title}\n\n${g.items.join("\n")}\n`);
const markdown = sections.length ? sections.join("\n") : "No notable changes.\n";

const out = argValue(argv, "--out");
if (out) {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, markdown);
} else {
  process.stdout.write(markdown);
}
