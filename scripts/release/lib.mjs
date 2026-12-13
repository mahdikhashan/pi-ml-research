// Shared helpers for the release scripts (no dependencies: Node built-ins and git only).
//
// Versions come from git tags `vMAJOR.MINOR.PATCH`. Commits since the last such tag are read as
// Conventional Commits (https://www.conventionalcommits.org/) to pick the next version and to write
// the release notes. See docs/releasing.md.
import { execFileSync } from "node:child_process";

const SEMVER_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
/** A version that can be built: stable, or a canary of one. */
export const BUILD_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-canary\.\d+)?$/;
export const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
// type(scope)!: subject
const HEADER = /^(?<type>[a-zA-Z]+)(?:\((?<scope>[^)]*)\))?(?<bang>!)?:\s*(?<subject>.+)$/;
const BREAKING_FOOTER = /^BREAKING[ -]CHANGE:/m;

/** Version of the first release when the repository has no `v*` tag yet. */
export const FIRST_VERSION = "0.1.0";

export function git(args, cwd = process.cwd()) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export function parseVersion(v) {
  const m = SEMVER.exec(v);
  if (!m) throw new Error(`not a MAJOR.MINOR.PATCH version: ${v}`);
  return m.slice(1, 4).map(Number);
}

function compareVersions(a, b) {
  const [x, y] = [parseVersion(a), parseVersion(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/**
 * Highest `vX.Y.Z` tag reachable from `ref`, or null. `anywhere` looks at every stable tag: the canary channel
 * (the `dev` branch) counts from the last stable release even though its merge commit is on `main` only.
 */
export function lastTag(ref = "HEAD", cwd, anywhere = false) {
  const tags = git(["tag", ...(anywhere ? [] : ["--merged", ref]), "--list", "v*"], cwd)
    .split("\n")
    .map((t) => t.trim())
    .filter((t) => SEMVER_TAG.test(t));
  if (tags.length === 0) return null;
  tags.sort((a, b) => compareVersions(a.slice(1), b.slice(1)));
  return tags[tags.length - 1];
}

/** Parse one commit message into its Conventional Commit parts (type is null when it is not one). */
export function parseCommit(sha, subject, body) {
  const m = HEADER.exec(subject.trim());
  const type = m ? m.groups.type.toLowerCase() : null;
  return {
    sha,
    type,
    scope: m?.groups.scope ?? null,
    subject: m ? m.groups.subject.trim() : subject.trim(),
    header: subject.trim(),
    breaking: Boolean(m?.groups.bang) || BREAKING_FOOTER.test(body),
  };
}

/** Commits in `from..to` (all commits up to `to` when `from` is null), oldest first, merges skipped. */
export function commitsSince(from, to = "HEAD", cwd) {
  const range = from ? `${from}..${to}` : to;
  const out = git(["log", "--no-merges", "--reverse", "--format=%H%x1f%s%x1f%b%x1e", range], cwd);
  return out
    .split("\x1e")
    .map((r) => r.replace(/^\n/, ""))
    .filter((r) => r.trim())
    .map((r) => {
      const [sha, subject, body = ""] = r.split("\x1f");
      return parseCommit(sha, subject, body);
    });
}

/** Commits that are bookkeeping, not changes: left out of the notes and of the bump. */
export function isNoise(c) {
  return (c.type === "chore" && c.scope === "release") || /^Merge (pull request|branch|remote-tracking branch) /.test(c.header);
}

/**
 * Bump from commits: breaking -> major, feat -> minor, anything else -> patch, nothing -> none.
 * While the major version is 0 the public API is not stable (semver §4): a breaking change bumps the
 * minor version instead of making 1.0.0.
 */
export function bumpFor(commits, previous) {
  const relevant = commits.filter((c) => !isNoise(c));
  if (relevant.length === 0) return "none";
  let bump = "patch";
  if (relevant.some((c) => c.type === "feat")) bump = "minor";
  if (relevant.some((c) => c.breaking)) bump = previous && parseVersion(previous)[0] === 0 ? "minor" : "major";
  return bump;
}

export function applyBump(previous, bump) {
  const [ma, mi, pa] = parseVersion(previous);
  if (bump === "major") return `${ma + 1}.0.0`;
  if (bump === "minor") return `${ma}.${mi + 1}.0`;
  if (bump === "patch") return `${ma}.${mi}.${pa + 1}`;
  throw new Error(`unknown bump: ${bump}`);
}

/**
 * The next release from the state of the repository.
 * Returns {version, previous, bump, commits}; version is null when there is nothing to release.
 */
export function nextRelease({ ref = "HEAD", cwd, releaseAs, canary } = {}) {
  const tag = lastTag(ref, cwd, canary !== undefined);
  const previous = tag ? tag.slice(1) : null;
  const commits = commitsSince(tag, ref, cwd);
  let bump = bumpFor(commits, previous);
  let version = bump === "none" ? null : previous ? applyBump(previous, bump) : FIRST_VERSION;
  if (bump !== "none" && !previous) bump = "initial";
  if (releaseAs) {
    // Manual override (workflow_dispatch input), e.g. to release 1.0.0. Must move forward.
    parseVersion(releaseAs);
    if (previous && compareVersions(releaseAs, previous) <= 0) {
      throw new Error(`release-as ${releaseAs} is not greater than the last release ${previous}`);
    }
    version = releaseAs;
    bump = "manual";
  }
  // a canary is a prerelease of the next stable version; the build number keeps canaries in order
  if (canary !== undefined && version) version = `${version}-canary.${canary}`;
  return { version, previous, bump, commits: commits.filter((c) => !isNoise(c)).length };
}

/** Value of `--name value` in argv, or undefined. */
export function argValue(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}
