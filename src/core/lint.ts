// Static checks on a parsed grammar. Everything llama.cpp would reject is an error; things that only look
// wrong are warnings. The matcher and sample generator require a grammar with no errors.
import { showChar } from './types';
import type { Alt, Diagnostic, Grammar, Item, Rule, Span } from './types';

/** Rules by name. When a name is defined twice the last definition wins, like llama.cpp. */
export function effectiveRules(g: Grammar): Map<string, Rule> {
  const m = new Map<string, Rule>();
  for (const r of g.rules) m.set(r.name, r);
  return m;
}

export const hasErrors = (d: Diagnostic[]): boolean => d.some((x) => x.severity === 'error');

/** Calls fn for every item in the alternation, depth first (groups and repeats included). */
export function walk(alt: Alt, fn: (item: Item) => void): void {
  const visit = (item: Item): void => {
    fn(item);
    if (item.kind === 'group') walk(item.body, fn);
    else if (item.kind === 'repeat') visit(item.item);
  };
  for (const s of alt.alts) for (const it of s.items) visit(it);
}

/** Which rules can match the empty string (true nullability, computed as a fixpoint). */
export function nullableRules(rules: Map<string, Rule>): Set<string> {
  const nullable = new Set<string>();
  const alt = (a: Alt): boolean => a.alts.some((s) => s.items.every((x) => nullableItem(x, nullable)));
  // Worklist: a rule is re-checked only when a rule it mentions became nullable (a plain fixpoint loop is quadratic on long chains).
  const users = new Map<string, Rule[]>();
  for (const r of rules.values()) walk(r.body, (it) => { if (it.kind === 'ref') (users.get(it.name) ?? users.set(it.name, []).get(it.name)!).push(r); });
  const todo = [...rules.values()];
  for (let r = todo.pop(); r; r = todo.pop()) {
    if (nullable.has(r.name) || !alt(r.body)) continue;
    nullable.add(r.name);
    todo.push(...(users.get(r.name) ?? []));
  }
  return nullable;
}

/** Left-recursion cycles reported per grammar; a hostile grammar can have one per rule. */
const MAX_CYCLE_REPORTS = 50;

const point = (span: Span): Span => ({ start: span.start, end: span.start });

export function lint(g: Grammar): Diagnostic[] {
  // Syntax errors first: later checks would only report knock-on problems from rules that failed to parse.
  if (g.diagnostics.length > 0) return [...g.diagnostics];

  const out: Diagnostic[] = [];
  const add = (severity: Diagnostic['severity'], kind: Diagnostic['kind'], message: string, span: Span): void => {
    out.push({ severity, kind, message, span });
  };
  const rules = effectiveRules(g);
  const nullable = nullableRules(rules);

  // duplicate definitions
  const seen = new Map<string, Rule>();
  for (const r of g.rules) {
    const first = seen.get(r.name);
    if (first) {
      add('warning', 'duplicate-rule', `rule "${r.name}" is already defined on line ${first.nameSpan.start.line}; llama.cpp silently keeps only the last definition`, r.nameSpan);
    }
    seen.set(r.name, r);
  }

  if (!rules.has('root')) {
    add('error', 'missing-root', 'the grammar has no "root" rule (llama.cpp starts matching at "root")', g.rules[0] ? point(g.rules[0].span) : { start: { offset: 0, line: 1, col: 1 }, end: { offset: 0, line: 1, col: 1 } });
  }

  // item level checks
  for (const r of g.rules) {
    walk(r.body, (it) => {
      switch (it.kind) {
        case 'ref':
          if (!rules.has(it.name)) add('error', 'undefined-rule', `rule "${it.name}" is not defined`, it.span);
          break;
        case 'token':
          add('error', 'unsupported', 'tokens (<[id]> or <text>) need a model vocabulary and are unsupported in gbnf-scope', it.span);
          break;
        case 'class':
          if (it.ranges.length === 0) {
            add('warning', 'empty-class', 'empty character class: llama.cpp treats it as matching the empty string', it.span);
          }
          for (const [lo, hi] of it.ranges) {
            if (lo > hi) add('warning', 'empty-class', `character range ${showChar(lo)}-${showChar(hi)} is empty because its start is above its end`, it.span);
          }
          break;
        case 'repeat':
          if (it.max === null && nullableItem(it.item, nullable)) {
            add('error', 'left-recursion', `"${it.op}" repeats something that can match the empty string, so it can loop forever; llama.cpp rejects this as left recursion`, it.span);
          }
          break;
        default:
          break;
      }
    });
  }

  // left recursion, including through nullable prefixes
  const edges = new Map<string, Set<string>>();
  for (const r of rules.values()) edges.set(r.name, leftRefs(r.body, nullable, new Set()));
  const state = new Map<string, 1 | 2>(); // 1 = on the current path, 2 = done
  const path: string[] = [];
  const reported = new Set<string>();
  // Iterative depth-first search (a rule chain can be thousands long). Reports at most MAX_CYCLE_REPORTS cycles.
  const dfs = (start: string): void => {
    const stack: [string, Iterator<string>][] = [];
    const enter = (name: string): void => {
      state.set(name, 1);
      path.push(name);
      stack.push([name, (edges.get(name) ?? new Set<string>()).values()]);
    };
    enter(start);
    while (stack.length > 0) {
      const [name, it] = stack[stack.length - 1]!;
      const step = it.next();
      if (step.done) {
        stack.pop();
        path.pop();
        state.set(name, 2);
        continue;
      }
      const next = step.value;
      if (!rules.has(next)) continue;
      const s = state.get(next);
      if (s === 1) {
        if (reported.size >= MAX_CYCLE_REPORTS) continue;
        const cycle = path.slice(path.indexOf(next));
        const key = [...cycle].sort().join(',');
        if (!reported.has(key)) {
          reported.add(key);
          add('error', 'left-recursion', `left recursion: ${[...cycle, next].join(' -> ')}; llama.cpp rejects such grammars`, rules.get(next)!.nameSpan);
        }
      } else if (s === undefined) enter(next);
    }
  };
  for (const r of g.rules) if (!state.has(r.name) && rules.get(r.name) === r) dfs(r.name);

  // unused rules (only meaningful when there is a root)
  if (rules.has('root')) {
    const reach = new Set<string>();
    const stack = ['root'];
    while (stack.length) {
      const n = stack.pop()!;
      if (reach.has(n)) continue;
      reach.add(n);
      const r = rules.get(n);
      if (r) walk(r.body, (it) => { if (it.kind === 'ref') stack.push(it.name); });
    }
    for (const r of rules.values()) {
      if (!reach.has(r.name)) add('warning', 'unused-rule', `rule "${r.name}" is never used from "root"`, r.nameSpan);
    }
  }

  return out.sort((a, b) => a.span.start.offset - b.span.start.offset || (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));
}

function nullableItem(it: Item, nullable: Set<string>): boolean {
  switch (it.kind) {
    case 'lit': return it.chars.length === 0;
    case 'class': return it.ranges.length === 0;
    case 'ref': return nullable.has(it.name);
    case 'group': return it.body.alts.some((s) => s.items.every((x) => nullableItem(x, nullable)));
    case 'repeat': return it.min === 0 || it.max === 0 || nullableItem(it.item, nullable);
    default: return false;
  }
}

/** Rules that can be entered without consuming any character first (skipping nullable prefixes). */
function leftRefs(alt: Alt, nullable: Set<string>, acc: Set<string>): Set<string> {
  const item = (it: Item): void => {
    if (it.kind === 'ref') acc.add(it.name);
    else if (it.kind === 'group') leftRefs(it.body, nullable, acc);
    else if (it.kind === 'repeat' && it.max !== 0) item(it.item);
  };
  for (const s of alt.alts) {
    for (const it of s.items) {
      item(it);
      if (!nullableItem(it, nullable)) break;
    }
  }
  return acc;
}
