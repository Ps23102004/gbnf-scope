import { describe, expect, it } from 'vitest';
import { hasErrors, lint, nullableRules, effectiveRules } from '../src/core/lint';
import { parse } from '../src/core/parser';
import type { Diagnostic, DiagnosticKind } from '../src/core/types';
import { grammarNames, readGrammar } from './fixtures';

const run = (src: string): Diagnostic[] => lint(parse(src));
const kinds = (src: string): DiagnosticKind[] => run(src).map((d) => d.kind);

describe('lint: clean grammars', () => {
  it.each(grammarNames)('%s has no errors', (name) => {
    expect(run(readGrammar(name)).filter((d) => d.severity === 'error')).toEqual([]);
  });
  it('a tiny grammar is completely clean', () => {
    expect(run('root ::= "a"\n')).toEqual([]);
  });
});

describe('lint: one test per diagnostic kind', () => {
  it('syntax-error is returned alone, without knock-on errors', () => {
    const d = run('root ::= a\na ::= *\n');
    expect(d.map((x) => x.kind)).toEqual(['syntax-error']);
    expect(d[0]!.span.start.line).toBe(2);
  });

  it('missing-root', () => {
    const d = run('a ::= "x"\n');
    expect(d.filter((x) => x.kind === 'missing-root')).toHaveLength(1);
    expect(d[0]).toMatchObject({ severity: 'error', kind: 'missing-root' });
  });
  it('missing-root on an empty grammar', () => {
    expect(kinds('')).toEqual(['missing-root']);
  });

  it('undefined-rule points at the reference', () => {
    const d = run('root ::= "a" nope\n');
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ severity: 'error', kind: 'undefined-rule', span: { start: { line: 1, col: 14 } } });
    expect(d[0]!.message).toContain('nope');
  });
  it('undefined-rule inside groups and repetitions', () => {
    expect(kinds('root ::= ("a" | (x)*)\n')).toEqual(['undefined-rule']);
  });

  it('left-recursion: direct', () => {
    const d = run('root ::= expr\nexpr ::= expr "+" "1" | "1"\n');
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ severity: 'error', kind: 'left-recursion', span: { start: { line: 2 } } });
    expect(d[0]!.message).toContain('expr -> expr');
  });
  it('left-recursion: indirect (a ::= b, b ::= a "x")', () => {
    const d = run('root ::= a\na ::= b\nb ::= a "x"\n');
    const lr = d.filter((x) => x.kind === 'left-recursion');
    expect(lr).toHaveLength(1);
    expect(lr[0]!.message).toMatch(/a -> b -> a/);
  });
  it('left-recursion: hidden behind a nullable prefix', () => {
    expect(kinds('root ::= a\na ::= b? a "x" | "y"\nb ::= "z"\n')).toEqual(['left-recursion']);
  });
  it('left-recursion: hidden behind a transitively nullable rule', () => {
    expect(kinds('root ::= a\na ::= n a "x" | "y"\nn ::= m\nm ::= ""\n')).toEqual(['left-recursion']);
  });
  it('right recursion is fine', () => {
    expect(run('root ::= a\na ::= "x" a | "y"\n')).toEqual([]);
  });
  it('recursion after a non-nullable prefix is fine', () => {
    expect(run('root ::= a\na ::= "(" a ")" | "y"\n')).toEqual([]);
  });
  it('left-recursion: unbounded repetition of something empty', () => {
    const d = run('root ::= ("a"?)*\n');
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ kind: 'left-recursion' });
    expect(d[0]!.message).toMatch(/repeats something that can match the empty string/);
  });
  it('a bounded repetition of something empty is fine', () => {
    expect(run('root ::= ("a"?){0,3}\n')).toEqual([]);
  });
  it('mutual recursion is reported once', () => {
    expect(kinds('root ::= a\na ::= b | "x"\nb ::= a | "y"\n').filter((k) => k === 'left-recursion')).toHaveLength(1);
  });

  it('unused-rule is a warning at the rule name', () => {
    const d = run('root ::= "a"\nextra ::= "b"\n');
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ severity: 'warning', kind: 'unused-rule', span: { start: { line: 2, col: 1 } } });
    expect(hasErrors(d)).toBe(false);
  });
  it('does not report unused rules when root is missing', () => {
    expect(kinds('a ::= "x"\n')).toEqual(['missing-root']);
  });

  it('unsupported: tokens are reported, never a crash', () => {
    const d = run('root ::= <[123]> !<think> "x"\n');
    expect(d.map((x) => x.kind)).toEqual(['unsupported', 'unsupported']);
    expect(d[0]!.severity).toBe('error');
    expect(d[0]!.message).toMatch(/unsupported in gbnf-scope/);
  });

  it('duplicate-rule warns and the last definition wins', () => {
    const g = parse('root ::= "a"\nroot ::= "b"\n');
    const d = lint(g);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ severity: 'warning', kind: 'duplicate-rule', span: { start: { line: 2 } } });
    expect(effectiveRules(g).get('root')!.span.start.line).toBe(2);
  });

  it('empty-class: [] and reversed ranges are warnings', () => {
    expect(kinds('root ::= []\n')).toEqual(['empty-class']);
    expect(kinds('root ::= [z-a]\n')).toEqual(['empty-class']);
    expect(run('root ::= [z-a]\n')[0]!.severity).toBe('warning');
  });
});

describe('lint: helpers', () => {
  it('nullableRules follows chains', () => {
    const g = parse('a ::= b\nb ::= c "x"?\nc ::= ""\nd ::= "x"\n');
    expect([...nullableRules(effectiveRules(g))].sort()).toEqual(['a', 'b', 'c']);
  });
  it('diagnostics are sorted by position', () => {
    const d = run('root ::= b a\na ::= "x"\nz ::= "y"\n');
    const offs = d.map((x) => x.span.start.offset);
    expect(offs).toEqual([...offs].sort((p, q) => p - q));
  });
});
