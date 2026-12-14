// Auto model routing: pick a model for one request from the models that can authenticate.
// The order is: cheapest, then fastest, then strongest, among the models strong enough for the task.
// The catalog has prices, context windows and inputs, but no benchmark or latency figures, so strength and
// speed are estimates from the model's name and price, and speed is corrected by the calls made here.
// This module has no app imports, so it can be moved into its own package; pass `strategy` to change the order.

export const AUTO = "auto";

/** 1: lookups and short commands. 2: ordinary work. 3: reasoning, code, review. */
export type Tier = 1 | 2 | 3;

export interface Candidate {
  provider: string;
  id: string;
  name: string;
  cost: { input: number; output: number }; // $ per million tokens
  input: string[];
  contextWindow: number;
  reasoning: boolean;
  /** Covered by a subscription or token plan: a price of zero there is not "free". */
  planBilled: boolean;
}

export interface Need {
  tier: Tier;
  /** Tokens the request is expected to take, without the answer. */
  tokens: number;
  images?: boolean;
}

export interface Choice {
  provider: string;
  id: string;
  name: string;
  reason: string;
}

export type Strategy = (a: Candidate, b: Candidate, stats: Stats) => number;

const word = (names: string) => new RegExp(`(^|[-_/.: ])(${names})($|[-_/.: ])`, "i");
const SMALL = word("haiku|nano|mini|tiny|lite|small|instant|[1-9]b|1[0-4]b");
const TOP = word("opus|fable|pro|ultra|max|large|405b|reasoner|o1|o3|o4");
const MID = word("sonnet|flash|medium|turbo|kimi|k2|glm|deepseek|qwen\\d*|gpt-4o?|70b");

/** Not for an interactive text request: batch and alias ids, and models for another job. */
const UNUSABLE = /:batch$|(^|\/)~|(^|\/)auto$|(^|[-_/])(embed(ding)?|tts|audio|realtime|transcribe|guard|safeguard|moderation|deep-research)([-_.:/]|$)/i;

export function strength(c: Candidate): Tier {
  const s = `${c.id} ${c.name}`;
  if (SMALL.test(s)) return 1;
  if (TOP.test(s)) return 3;
  if (MID.test(s)) return 2;
  if (c.cost.output >= 10) return 3;
  return c.cost.output >= 2 || c.reasoning ? 2 : 1;
}

/** What one more call costs, for ordering: free, then plan-covered (bigger models use the plan faster), then paid. */
export function price(c: Candidate): number {
  if (c.planBilled) return 0.1 * strength(c);
  const perMillion = (3 * c.cost.input + c.cost.output) / 4;
  return perMillion === 0 ? 0 : 1 + perMillion;
}

const speed = (c: Candidate) => 4 - strength(c); // small models answer first

const COOLDOWN_MS = 10 * 60_000;

/** What the calls made here showed: typical duration, and models that failed a moment ago. */
export class Stats {
  private ms = new Map<string, number>();
  private failed = new Map<string, number>();
  constructor(private now: () => number = Date.now) {}
  report(c: { provider: string; id: string }, ok: boolean, ms: number): void {
    const key = `${c.provider}/${c.id}`;
    if (!ok) return void this.failed.set(key, this.now());
    this.failed.delete(key);
    const before = this.ms.get(key);
    this.ms.set(key, before === undefined ? ms : 0.7 * before + 0.3 * ms);
  }
  duration = (c: Candidate) => this.ms.get(`${c.provider}/${c.id}`);
  cooling = (c: Candidate) => this.now() - (this.failed.get(`${c.provider}/${c.id}`) ?? -Infinity) < COOLDOWN_MS;
}

export const cheapestFastestStrongest: Strategy = (a, b, stats) =>
  price(a) - price(b) ||
  speed(b) - speed(a) ||
  (stats.duration(a) ?? Infinity) - (stats.duration(b) ?? Infinity) || 0;

const KIND: Record<Tier, string> = { 1: "a simple request", 2: "an ordinary request", 3: "a demanding request" };

/**
 * The models to try, best first: the first is the choice, the rest are the fallbacks. Empty when no model
 * can take the request. A fallback is taken from another provider where there is one, so that a provider
 * that is down or rate limited does not use up every attempt.
 */
export function route(all: Candidate[], need: Need, stats: Stats, strategy: Strategy = cheapestFastestStrongest, limit = 3): Choice[] {
  const fits = all.filter((c) => !UNUSABLE.test(c.id) && c.cost.input >= 0 && c.cost.output >= 0 && c.contextWindow >= need.tokens + 8000 && (!need.images || c.input.includes("image")));
  const ready = fits.filter((c) => !stats.cooling(c));
  const pool = ready.length ? ready : fits;
  if (!pool.length) return [];
  const best = Math.max(...pool.map(strength));
  const strong = pool.filter((c) => strength(c) >= Math.min(need.tier, best));
  const ranked = [...strong].sort((a, b) => strategy(a, b, stats) || strength(b) - strength(a) || `${a.provider}/${a.id}`.localeCompare(`${b.provider}/${b.id}`));
  const picked: Candidate[] = [];
  while (ranked.length && picked.length < limit) {
    const next = ranked.findIndex((c) => !picked.some((p) => p.provider === c.provider));
    picked.push(...ranked.splice(Math.max(0, next), 1));
  }
  return picked.map((c) => ({
    provider: c.provider,
    id: c.id,
    name: c.name,
    reason: `${price(c) === 0 ? "free" : c.planBilled ? "covered by your plan" : "lowest price"}, strong enough for ${KIND[need.tier]}${best < need.tier ? " (best available)" : ""}`,
  }));
}

/** The models a reply can move up to from `current`, best first: stronger ones, or among the strongest a dearer
 *  one (names and prices are all there is to go by). Empty when nothing is above it. */
export function stronger(all: Candidate[], current: { provider: string; id: string }, tokens: number, stats: Stats, images = false): Choice[] {
  const mine = all.find((c) => c.provider === current.provider && c.id === current.id);
  if (!mine) return [];
  const above = all.filter((c) => c !== mine && (strength(c) > strength(mine) || (strength(c) === 3 && strength(mine) === 3 && price(c) > price(mine))));
  return route(above, { tier: 3, tokens, images }, stats);
}

// ---- how demanding a request is ----------------------------------------------------------------------

const HARD = /(^|\s)\/[a-z-]+|\b(implement|reimplement|prove|derive|analy[sz]e|review|critique|compare|gaps?|design|novelty|audit|synthesi[sz]e|why|trade-?offs?|step by step|contradict\w*|disagree\w*|inconsisten\w*|conflict\w*|open problems?|limitations|weakness(es)?|your (view|opinion))\b/i;
/** A short command for the app: a verb and then the thing to show. "list every contradiction" is not one. */
const EASY = /^\s*(please\s+)?((show|open|list|highlight|hide|zoom( in| out)?( on| to)?|select|go to|switch( to)?)\s+(me\s+)?((all|the|this|these|my|a)\s+)*(\S+\s+)?(map|graph|lineage|timeline|pdf|page|view|tab|papers?|branch(es)?|jobs?|highlights?|citations?|datasets|methods|questions|opportunities)\b|what is the title|thanks|thank you|hi|hello)/i;

export function chatTier(text: string): Tier {
  if (HARD.test(text) || text.length > 1200) return 3;
  return EASY.test(text) && text.length < 200 ? 1 : 2;
}

export const ROLE_TIER: Record<string, Tier> = { extractor: 2, auditor: 1, namer: 1, synthesizer: 2, verifier: 1, strategist: 3, enricher: 1 };

export const tokensOf = (...texts: string[]) => Math.ceil(texts.reduce((n, t) => n + t.length, 0) / 4);
