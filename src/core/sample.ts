// Random sample generator: strings that the grammar accepts. Uses a seeded PRNG (same seed, same output) and a
// depth bound; past the bound it always takes the shortest derivation so generation always terminates.
import { effectiveRules, hasErrors, lint } from './lint';
import { GrammarError } from './matcher';
import type { Alt, Grammar, Item, Seq } from './types';

export interface SampleOptions {
  seed?: number;
  /** How many rule expansions deep random choices may go before the shortest derivation is forced. */
  maxDepth?: number;
  /** Soft cap on the length of one sample in code points; past it the shortest derivation is forced. */
  maxLength?: number;
}

/** mulberry32: tiny seeded PRNG returning floats in [0, 1). */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MAX_CP = 0x10ffff;
type Range = [number, number];

/** Sorted, merged ranges of the code points a class can match (surrogates removed). */
function classRanges(ranges: Range[], negated: boolean): Range[] {
  const sorted = ranges.filter(([lo, hi]) => lo <= hi).sort((p, q) => p[0] - q[0]);
  const merged: Range[] = [];
  for (const [lo, hi] of sorted) {
    const last = merged[merged.length - 1];
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi);
    else merged.push([lo, hi]);
  }
  let out = merged;
  if (negated) {
    out = [];
    let from = 0;
    for (const [lo, hi] of merged) {
      if (lo > from) out.push([from, lo - 1]);
      from = hi + 1;
    }
    if (from <= MAX_CP) out.push([from, MAX_CP]);
  }
  // drop the surrogate block: those are not real characters
  return out.flatMap(([lo, hi]): Range[] =>
    hi < 0xd800 || lo > 0xdfff ? [[lo, hi]] : [[lo, Math.min(hi, 0xd7ff)], [Math.max(lo, 0xe000), hi]].filter((r): r is Range => r[0] <= r[1]),
  );
}

function pick(rs: Range[], rng: () => number): number {
  const total = rs.reduce((n, [lo, hi]) => n + hi - lo + 1, 0);
  let k = Math.floor(rng() * total);
  for (const [lo, hi] of rs) {
    if (k <= hi - lo) return lo + k;
    k -= hi - lo + 1;
  }
  return rs[0]![0];
}

function pickChar(rs: Range[], rng: () => number): number {
  // prefer printable ASCII so samples stay readable
  const printable = rs.map(([lo, hi]): Range => [Math.max(lo, 0x20), Math.min(hi, 0x7e)]).filter(([lo, hi]) => lo <= hi);
  return printable.length > 0 && rng() < 0.9 ? pick(printable, rng) : pick(rs, rng);
}

export function generate(g: Grammar, count: number, opts: SampleOptions = {}): string[] {
  const diags = lint(g);
  if (hasErrors(diags)) throw new GrammarError(diags);
  const rules = effectiveRules(g);
  const maxDepth = opts.maxDepth ?? 8;
  const maxLength = opts.maxLength ?? 300;
  const rng = makeRng(opts.seed ?? 1);

  // height = fewest nested rule expansions needed to finish; Infinity = no finite derivation
  const height = new Map<string, number>();
  for (const r of rules.keys()) height.set(r, Infinity);
  const hItem = (it: Item): number => {
    switch (it.kind) {
      case 'class': return it.ranges.length === 0 || classRanges(it.ranges, it.negated).length > 0 ? 0 : Infinity;
      case 'ref': return 1 + (height.get(it.name) ?? Infinity);
      case 'group': return hAlt(it.body);
      case 'repeat': return it.min === 0 || it.max === 0 ? 0 : hItem(it.item);
      default: return 0;
    }
  };
  const hSeq = (s: Seq): number => s.items.reduce((m, it) => Math.max(m, hItem(it)), 0);
  const hAlt = (a: Alt): number => a.alts.reduce((m, s) => Math.min(m, hSeq(s)), Infinity);
  for (let changed = true; changed; ) {
    changed = false;
    for (const r of rules.values()) {
      const h = hAlt(r.body);
      if (h < height.get(r.name)!) {
        height.set(r.name, h);
        changed = true;
      }
    }
  }
  if (!Number.isFinite(height.get('root'))) throw new Error('the grammar has no finite derivation from "root", so no sample can be generated');

  const one = (): string => {
    const out: number[] = [];
    const genAlt = (alt: Alt, budget: number): void => {
      const forced = out.length > maxLength;
      const hs = alt.alts.map(hSeq);
      const best = Math.min(...hs);
      const eligible = alt.alts.filter((_, k) => !forced && hs[k]! <= budget && Number.isFinite(hs[k]!));
      const chosen = eligible.length > 0 ? eligible[Math.floor(rng() * eligible.length)]! : alt.alts[hs.indexOf(best)]!;
      for (const it of chosen.items) genItem(it, budget);
    };
    const genItem = (it: Item, budget: number): void => {
      switch (it.kind) {
        case 'lit': for (const c of it.chars) out.push(c); break;
        case 'class': if (it.ranges.length > 0) out.push(pickChar(classRanges(it.ranges, it.negated), rng)); break;
        case 'any': out.push(pickChar(classRanges([], true), rng)); break;
        case 'ref': genAlt(rules.get(it.name)!.body, budget - 1); break;
        case 'group': genAlt(it.body, budget); break;
        case 'repeat': {
          const free = out.length <= maxLength && budget > 0 && hItem(it.item) <= budget;
          const top = it.max === null ? it.min + 3 : Math.min(it.max, it.min + 3);
          const n = free ? it.min + Math.floor(rng() * (top - it.min + 1)) : it.min;
          for (let k = 0; k < n; k++) genItem(it.item, budget);
          break;
        }
        case 'token': break; // lint rejects tokens before we get here
      }
    };
    genAlt(rules.get('root')!.body, maxDepth);
    let s = '';
    for (let k = 0; k < out.length; k += 8192) s += String.fromCodePoint(...out.slice(k, k + 8192)); // chunked: a huge spread overflows the stack
    return s;
  };

  return Array.from({ length: count }, one);
}
