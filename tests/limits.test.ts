// Regression tests for hostile input: deep nesting, long rule chains, big compiled grammars, long texts.
import { describe, expect, it } from 'vitest';
import { run } from '../src/cli';
import { hasErrors, lint } from '../src/core/lint';
import { compile, match } from '../src/core/matcher';
import { MAX_DEPTH, parse } from '../src/core/parser';
import { generate } from '../src/core/sample';
import { ruleSvgText } from '../src/web/diagram';

function cli(files: Record<string, string>, ...argv: string[]) {
  let out = '';
  let err = '';
  const code = run(argv, {
    out: (s) => (out += s),
    err: (s) => (err += s),
    readFile: (p) => {
      if (p in files) return files[p]!;
      throw new Error('no such file ' + p);
    },
  });
  return { code, out, err };
}

describe('stack depth (hostile grammars never overflow the stack)', () => {
  it('a grammar at the nesting limit works end to end (lint, compile, match, sample, diagram)', () => {
    const g = parse('root ::= ' + '('.repeat(150) + '"a"' + ')?'.repeat(150) + '"b"' + '?'.repeat(MAX_DEPTH - 152) + '\n');
    expect(hasErrors(lint(g))).toBe(false);
    expect(match(compile(g), 'ba').status).toBe('rejected');
    expect(match(compile(g), 'ab').status).toBe('accepted');
    expect(generate(g, 3)).toHaveLength(3);
    expect(ruleSvgText(g.rules[0]!)).toContain('svg');
  });
  const stacked = 'root ::= "a"' + '?'.repeat(8000) + '\n';
  const chain = (n: number) => Array.from({ length: n }, (_, k) => (k === 0 ? 'root' : 'r' + k) + ' ::= r' + (k + 1)).join('\n') + '\nr' + n + ' ::= "a"\n';

  it('8000 stacked "?" is a clear syntax error, not a RangeError', () => {
    const d = lint(parse(stacked));
    expect(hasErrors(d)).toBe(true);
    expect(d[0]!.kind).toBe('syntax-error');
    expect(d[0]!.message).toMatch(/nested more than/);
    expect(d[0]!.span.start.line).toBe(1);
  });
  it('a moderate stack of repetition operators still works', () => {
    expect(hasErrors(lint(parse('root ::= "a"' + '?'.repeat(400) + '\n')))).toBe(false);
  });
  it('a long chain of rules is linted without recursion', () => {
    expect(hasErrors(lint(parse(chain(9000))))).toBe(false);
  });
  it('a chain that ends in a cycle still reports left recursion', () => {
    const src = chain(9000) + 'r9000 ::= root\n';
    const d = lint(parse(src)).filter((x) => x.kind === 'left-recursion');
    expect(d.length).toBeGreaterThan(0);
  });
  it('30,000 rules is a clear limit error', () => {
    const d = lint(parse(chain(30000)));
    expect(d[0]!.message).toMatch(/more than 10,?000 rules/);
  });
  it('the CLI exits 2 (not 1, "rejected") for both hostile grammars', () => {
    for (const src of [stacked, chain(30000)]) {
      const r = cli({ 'g.gbnf': src }, 'check', 'g.gbnf', '--text', 'a');
      expect(r.code).toBe(2);
      expect(r.err).toContain('grammar has errors');
    }
  });
  it('an unexpected internal error becomes exit 2 with one line, not a stack trace', () => {
    let err = '';
    const code = run(['check', 'g.gbnf'], {
      out: () => {
        throw new RangeError('Maximum call stack size exceeded');
      },
      err: (s) => (err += s),
      readFile: () => 'root ::= "a"\n',
    });
    expect(code).toBe(2);
    expect(err.trim().split('\n')).toHaveLength(1);
  });
});
