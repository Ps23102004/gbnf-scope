// Pushdown matcher: runs a grammar over an input string one Unicode code point at a time.
//
// The grammar is compiled to a flat list of rule alternatives (repetition and groups become small synthesized
// rules, the same way llama.cpp does it). A parse state is a stack of "next element to match" positions kept as
// hash-consed linked nodes, so equal stacks are shared and deduplicated. After each code point every state that
// can consume it is advanced, and nonterminals on top of a stack are expanded until only terminals remain.
// Lint-clean grammars have no left recursion, so each expansion terminates. Ambiguous grammars can still create
// exponentially many distinct stacks, which is why the number of live states, the total work (a base amount plus
// an allowance per input character, so long inputs to unambiguous grammars are fine) and the memory are capped.
import { effectiveRules, hasErrors, lint } from './lint';
import type { Diagnostic, Grammar, Item, Seq } from './types';

export type MatchStatus = 'accepted' | 'incomplete' | 'rejected' | 'limit-exceeded';

export interface MatchResult {
  status: MatchStatus;
  /**
   * accepted / incomplete: number of code points consumed (the input length).
   * rejected: 0-based code point offset of the first code point that cannot be consumed.
   * limit-exceeded: the offset at which the work limit was hit.
   */
  offset: number;
  /** What may come next (rejected and incomplete): quoted characters, [classes], or "end of input". */
  expected: string[];
  /** Named rules that were being matched at that point. */
  rules: string[];
  /** Rule nesting (outermost first) of one live parse at that point, for display. */
  context: string[];
  /** For rejected: true when the text before the offset is already a complete match. */
  canEnd: boolean;
  message?: string;
}

export interface Limits {
  /** maximum number of distinct parse states alive after one code point (the ambiguity guard) */
  maxStates: number;
  /** base number of expansion steps, independent of the input length */
  maxSteps: number;
  /** extra expansion steps allowed per code point of input; the total budget is maxSteps + maxStepsPerChar * length */
  maxStepsPerChar: number;
  /** maximum number of distinct stack nodes kept in memory (about 65 bytes each) */
  maxNodes: number;
}
export const DEFAULT_LIMITS: Limits = { maxStates: 10_000, maxSteps: 3_000_000, maxStepsPerChar: 200, maxNodes: 2_000_000 };

export class GrammarError extends Error {
  constructor(readonly diagnostics: Diagnostic[]) {
    super('grammar has errors: ' + diagnostics.filter((d) => d.severity === 'error').map((d) => d.message).join('; '));
  }
}

interface CharSet {
  ranges: number[]; // flat [lo, hi, lo, hi ...]
  negated: boolean;
  label: string;
}
type Elem = { ref: number } | { set: CharSet };

export interface Compiled {
  elems: Elem[];
  owner: string[]; // named rule that owns each position
  next: number[]; // following position in the same alternative, or -1
  altStarts: number[][]; // per rule id: first position of each alternative (-1 for an empty one)
  root: number;
}

export function showChar(c: number): string {
  if (c === 10) return '\\n';
  if (c === 9) return '\\t';
  if (c === 13) return '\\r';
  if (c === 32) return ' ';
  if (c < 32 || c === 127) return '\\x' + c.toString(16).padStart(2, '0');
  if (c > 126 && c < 256) return c < 160 ? '\\x' + c.toString(16) : String.fromCodePoint(c);
  if (c >= 0xd800 && c <= 0xdfff) return '\\u' + c.toString(16);
  return String.fromCodePoint(c);
}

/** Human readable form of a character set: "a", [a-z], [^"\\\\] or . for the wildcard. */
export function charSetLabel(ranges: [number, number][], negated: boolean): string {
  if (negated && ranges.length === 0) return '.';
  if (!negated && ranges.length === 1 && ranges[0]![0] === ranges[0]![1]) {
    const c = ranges[0]![0];
    return '"' + (c === 34 ? '\\"' : c === 92 ? '\\\\' : showChar(c)) + '"';
  }
  const body = ranges.map(([lo, hi]) => (lo === hi ? showChar(lo) : showChar(lo) + '-' + showChar(hi))).join('');
  return '[' + (negated ? '^' : '') + body + ']';
}

function makeSet(ranges: [number, number][], negated: boolean): CharSet {
  return { ranges: ranges.flat(), negated, label: charSetLabel(ranges, negated) };
}

/** Most elements (literal characters, sets and rule references) a grammar may compile to. */
export const MAX_COMPILED_ELEMS = 200_000;

/** Compiles a grammar. Throws GrammarError if lint finds errors or the compiled size passes MAX_COMPILED_ELEMS. */
export function compile(g: Grammar): Compiled {
  const diags = lint(g);
  if (hasErrors(diags)) throw new GrammarError(diags);
  return build(g);
}

/** Lint plus a trial compile: every diagnostic a user should see, and the compiled grammar when there are no errors. */
export function check(g: Grammar): { diagnostics: Diagnostic[]; compiled: Compiled | null } {
  const diagnostics = lint(g);
  if (hasErrors(diagnostics)) return { diagnostics, compiled: null };
  try {
    return { diagnostics, compiled: build(g) };
  } catch (e) {
    if (!(e instanceof GrammarError)) throw e;
    return { diagnostics: [...diagnostics, ...e.diagnostics], compiled: null };
  }
}

/** The compile step proper; the grammar must already be lint-clean. */
function build(g: Grammar): Compiled {
  const named = effectiveRules(g);
  // Repetition copies the repeated elements (min times, plus one rule per extra copy of a bounded range), so the
  // size is charged before anything is allocated. Rule references and groups are one element however large they are.
  let size = 0;
  let building = 'root';
  const charge = (n: number): void => {
    size += n;
    if (size > MAX_COMPILED_ELEMS) {
      const rule = named.get(building);
      throw new GrammarError([{
        severity: 'error',
        kind: 'too-large',
        message: `the grammar compiles to more than ${MAX_COMPILED_ELEMS.toLocaleString('en-US')} elements (while expanding rule "${building}"): long literals or classes repeated many times are copied once per repetition; shorten the literal, lower the counts, or move the repeated text into its own rule`,
        span: rule ? rule.nameSpan : { start: { offset: 0, line: 1, col: 1 }, end: { offset: 0, line: 1, col: 1 } },
      }]);
    }
  };
  const ruleOwner: string[] = [];
  const ruleAlts: Elem[][][] = [];
  const ids = new Map<string, number>();
  const queue: string[] = [];
  const newRule = (owner: string): number => {
    ruleOwner.push(owner);
    ruleAlts.push([]);
    return ruleAlts.length - 1;
  };
  const idOf = (name: string): number => {
    let id = ids.get(name);
    if (id === undefined) {
      id = newRule(name);
      ids.set(name, id);
      queue.push(name);
    }
    return id;
  };

  const seq = (s: Seq, owner: string): Elem[] => s.items.flatMap((it) => item(it, owner));
  const item = (it: Item, owner: string): Elem[] => {
    switch (it.kind) {
      case 'lit': charge(it.chars.length); return it.chars.map((c) => ({ set: makeSet([[c, c]], false) }));
      case 'class': charge(1); return it.ranges.length === 0 ? [] : [{ set: makeSet(it.ranges, it.negated) }];
      case 'any': charge(1); return [{ set: makeSet([], true) }];
      case 'ref': charge(1); return [{ ref: idOf(it.name) }];
      case 'group': {
        charge(1);
        const id = newRule(owner);
        ruleAlts[id] = it.body.alts.map((s) => seq(s, owner));
        return [{ ref: id }];
      }
      case 'repeat': {
        const inner = item(it.item, owner);
        const out: Elem[] = [];
        charge(inner.length * it.min + (it.max === null ? inner.length + 2 : (it.max - it.min) * (inner.length + 2)));
        for (let k = 0; k < it.min; k++) for (const e of inner) out.push(e);
        if (it.max === null) {
          const id = newRule(owner);
          ruleAlts[id] = [[...inner, { ref: id }], []];
          out.push({ ref: id });
        } else {
          let last = -1;
          for (let k = 0; k < it.max - it.min; k++) {
            const id = newRule(owner);
            ruleAlts[id] = [last < 0 ? [...inner] : [...inner, { ref: last }], []];
            last = id;
          }
          if (last >= 0) out.push({ ref: last });
        }
        return out;
      }
      case 'token': throw new Error('tokens are unsupported'); // lint reports them first
    }
  };

  const root = idOf('root');
  for (let q = 0; q < queue.length; q++) {
    const name = queue[q]!;
    building = name;
    const id = ids.get(name)!;
    ruleAlts[id] = named.get(name)!.body.alts.map((s) => seq(s, name));
  }

  const c: Compiled = { elems: [], owner: [], next: [], altStarts: [], root };
  ruleAlts.forEach((alts, rid) => {
    c.altStarts[rid] = alts.map((alt) => {
      if (alt.length === 0) return -1;
      const start = c.elems.length;
      alt.forEach((e, k) => {
        c.elems.push(e);
        c.owner.push(ruleOwner[rid]!);
        c.next.push(k < alt.length - 1 ? start + k + 1 : -1);
      });
      return start;
    });
  });
  return c;
}

function inSet(s: CharSet, ch: number): boolean {
  let found = false;
  const r = s.ranges;
  for (let k = 0; k < r.length; k += 2) {
    if (ch >= r[k]! && ch <= r[k + 1]!) {
      found = true;
      break;
    }
  }
  return found !== s.negated;
}

class CapExceeded extends Error {}

export function match(c: Compiled, input: string, limits: Partial<Limits> = {}): MatchResult {
  const { maxStates, maxSteps: baseSteps, maxStepsPerChar, maxNodes } = { ...DEFAULT_LIMITS, ...limits };
  const cps = Array.from(input, (ch) => ch.codePointAt(0)!);
  const maxSteps = baseSteps + maxStepsPerChar * cps.length;
  const nPos = c.elems.length + 1;

  // hash-consed stack nodes: node 0 is the empty stack ("complete")
  const nodePos: number[] = [-1];
  const nodeParent: number[] = [0];
  const nodeIds = new Map<number, number>();
  const intern = (pos: number, parent: number): number => {
    const key = parent * nPos + pos;
    let id = nodeIds.get(key);
    if (id === undefined) {
      if (nodePos.length >= maxNodes) throw new CapExceeded();
      id = nodePos.length;
      nodePos.push(pos);
      nodeParent.push(parent);
      nodeIds.set(key, id);
    }
    return id;
  };

  let steps = 0;
  /** Expands nonterminals on top of a stack until only terminals (or the empty stack) remain. */
  const advance = (start: number, out: Set<number>): void => {
    const todo = [start];
    const seen = new Set<number>();
    while (todo.length) {
      const s = todo.pop()!;
      if (seen.has(s)) continue;
      seen.add(s);
      if (++steps > maxSteps) throw new CapExceeded();
      if (s === 0) {
        out.add(0);
        continue;
      }
      const p = nodePos[s]!;
      const el = c.elems[p]!;
      if ('set' in el) {
        out.add(s);
        if (out.size > maxStates) throw new CapExceeded();
        continue;
      }
      const parent = nodeParent[s]!;
      const cont = c.next[p]! >= 0 ? intern(c.next[p]!, parent) : parent;
      for (const a of c.altStarts[el.ref]!) todo.push(a < 0 ? cont : intern(a, cont));
    }
  };

  let cur = new Set<number>();
  const describe = (states: Set<number>, offset: number, status: MatchStatus, canEnd: boolean, message?: string): MatchResult => {
    const expected = new Set<string>();
    const rules = new Set<string>();
    let context: string[] = [];
    for (const s of states) {
      if (s === 0) continue;
      const p = nodePos[s]!;
      expected.add((c.elems[p] as { set: CharSet }).set.label);
      rules.add(c.owner[p]!);
      if (context.length === 0) {
        const chain: string[] = [];
        for (let n = s; n !== 0; n = nodeParent[n]!) {
          const o = c.owner[nodePos[n]!]!;
          if (chain[chain.length - 1] !== o) chain.push(o);
        }
        context = chain.reverse();
      }
    }
    if (canEnd && status === 'rejected') expected.add('end of input');
    return { status, offset, expected: [...expected], rules: [...rules], context, canEnd, ...(message ? { message } : {}) };
  };

  let at = 0;
  try {
    for (const a of c.altStarts[c.root]!) advance(a < 0 ? 0 : intern(a, 0), cur);
    for (; at < cps.length; at++) {
      const ch = cps[at]!;
      const next = new Set<number>();
      for (const s of cur) {
        if (s === 0) continue;
        const p = nodePos[s]!;
        const el = c.elems[p] as { set: CharSet };
        if (!inSet(el.set, ch)) continue;
        const parent = nodeParent[s]!;
        advance(c.next[p]! >= 0 ? intern(c.next[p]!, parent) : parent, next);
      }
      if (next.size === 0) return describe(cur, at, 'rejected', cur.has(0));
      cur = next;
    }
  } catch (e) {
    if (!(e instanceof CapExceeded)) throw e;
    return {
      status: 'limit-exceeded', offset: at, expected: [], rules: [], context: [], canEnd: false,
      message: `work limit reached near offset ${at}: matching needed more than ${maxStates.toLocaleString('en-US')} parse states at once, ${maxSteps.toLocaleString('en-US')} steps for this input length, or ${maxNodes.toLocaleString('en-US')} stack nodes (the grammar may be very ambiguous, or the input very long and deeply nested)`,
    };
  }
  return cur.has(0) ? { status: 'accepted', offset: cps.length, expected: [], rules: [], context: [], canEnd: true }
    : describe(cur, cps.length, 'incomplete', false);
}

/** Compile and match in one call (compile once and reuse it when matching many inputs). */
export function matchGrammar(g: Grammar, input: string, limits?: Partial<Limits>): MatchResult {
  return match(compile(g), input, limits);
}
