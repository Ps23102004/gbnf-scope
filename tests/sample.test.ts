import { describe, expect, it } from 'vitest';
import { GrammarError, compile, match } from '../src/core/matcher';
import { parse } from '../src/core/parser';
import { generate, makeRng } from '../src/core/sample';
import { grammarNames, readGrammar } from './fixtures';

describe('property: every sample is accepted by the matcher', () => {
  it.each(grammarNames)('%s: 50 seeded samples are all accepted', (name) => {
    const g = parse(readGrammar(name));
    const c = compile(g);
    const samples = generate(g, 50, { seed: 7 });
    expect(samples).toHaveLength(50);
    for (const s of samples) {
      const r = match(c, s);
      expect(r.status, JSON.stringify(s)).toBe('accepted');
    }
  });

  it('holds for several seeds and depths on json.gbnf', () => {
    const g = parse(readGrammar('json'));
    const c = compile(g);
    for (const seed of [0, 1, 2, 99, 12345]) {
      for (const maxDepth of [0, 2, 5, 12]) {
        for (const s of generate(g, 10, { seed, maxDepth })) expect(match(c, s).status).toBe('accepted');
      }
    }
  });

  it('holds for repetition bounds and nesting', () => {
    const src = 'root ::= a{2,4} ("x" | b+){1,3} [^a-z]?\na ::= [0-9] | "(" a ")"\nb ::= "y" "z"?';
    const g = parse(src);
    const c = compile(g);
    for (const s of generate(g, 100, { seed: 3 })) expect(match(c, s).status).toBe('accepted');
  });
});

describe('determinism and shape', () => {
  it('same seed gives the same output, different seeds differ', () => {
    const g = parse(readGrammar('json'));
    expect(generate(g, 20, { seed: 5 })).toEqual(generate(g, 20, { seed: 5 }));
    expect(generate(g, 20, { seed: 5 })).not.toEqual(generate(g, 20, { seed: 6 }));
  });
  it('the PRNG is deterministic and in [0, 1)', () => {
    const a = makeRng(42);
    const b = makeRng(42);
    for (let k = 0; k < 1000; k++) {
      const x = a();
      expect(x).toBe(b());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });
  it('produces variety', () => {
    const g = parse(readGrammar('arithmetic'));
    expect(new Set(generate(g, 50, { seed: 1 })).size).toBeGreaterThan(10);
  });
  it('depth 0 forces the shortest derivation', () => {
    expect(generate(parse('root ::= "(" root ")" | "x"'), 5, { maxDepth: 0 })).toEqual(['x', 'x', 'x', 'x', 'x']);
  });
  it('a deeper bound allows recursion', () => {
    const out = generate(parse('root ::= "(" root ")" | "x"'), 40, { seed: 2, maxDepth: 6 });
    expect(out.some((s) => s.startsWith('('))).toBe(true);
    expect(out.every((s) => s.length <= 13)).toBe(true);
  });
  it('honours exact repetition counts and classes', () => {
    for (const s of generate(parse('root ::= [a-c]{3} "-" [^a-z]{2}'), 20, { seed: 4 })) {
      expect(s).toMatch(/^[a-c]{3}-[^a-z]{2}$/u);
    }
  });
  it('can produce non-ASCII characters', () => {
    const out = generate(parse(readGrammar('japanese')), 20, { seed: 1 }).join('');
    expect(out).toMatch(/[ぁ-ゟァ-ヿ、-〾一-鿿]/u);
  });
});

describe('errors', () => {
  it('refuses a grammar with errors', () => {
    expect(() => generate(parse('root ::= nope'), 1)).toThrow(GrammarError);
  });
  it('refuses a grammar with no finite derivation', () => {
    expect(() => generate(parse('root ::= "a" root'), 1)).toThrow(/no finite derivation/);
  });
});
