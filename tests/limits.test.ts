// Regression tests for hostile input: deep nesting, long rule chains, big compiled grammars, long texts.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run } from '../src/cli';
import { hasErrors, lint } from '../src/core/lint';
import { GrammarError, check, compile, match } from '../src/core/matcher';
import { readGrammar } from './fixtures';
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
  it('sampling a grammar with a 150,000 character literal does not overflow the stack', () => {
    const [s] = generate(parse('root ::= "' + 'a'.repeat(150_000) + '"\n'), 1);
    expect(s).toHaveLength(150_000);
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

describe('per-input work budget scales with input length', () => {
  const list = compile(parse(readGrammar('list')));
  it('a 1.08 million character list is accepted (it used to be "too ambiguous")', () => {
    const text = '- item number one\n'.repeat(60_000);
    const t0 = Date.now();
    expect(match(list, text).status).toBe('accepted');
    expect(Date.now() - t0).toBeLessThan(5000);
  });
  it('the base budget alone would not be enough for this input, the per-character part is', () => {
    const c = compile(parse('root ::= [a-z]*'));
    const text = 'a'.repeat(20_000);
    expect(match(c, text, { maxSteps: 1000 }).status).toBe('accepted');
    expect(match(c, text, { maxSteps: 1000, maxStepsPerChar: 0 }).status).toBe('limit-exceeded');
  });
  it('the limit verdict is worded as a work limit, not as ambiguity of a long text', () => {
    const r = match(compile(parse('root ::= [a-z]*')), 'a'.repeat(100), { maxSteps: 50, maxStepsPerChar: 0 });
    expect(r.status).toBe('limit-exceeded');
    expect(r.message).toMatch(/work limit/);
  });
  it('the CLI reports a work limit as exit 2 on stderr, distinct from "rejected" (exit 1)', () => {
    const files = { 'a.gbnf': 'root ::= s\ns ::= "a" s t | "a" s u | "a"\nt ::= "a"?\nu ::= "b"?\n' };
    const text = 'a'.repeat(60);
    const r = cli(files, 'check', 'a.gbnf', '--text', text);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/work limit/);
    expect(r.out).toBe('');
    const j = cli(files, 'check', 'a.gbnf', '--text', text, '--json');
    expect(j.code).toBe(2);
    expect(JSON.parse(j.out).match.status).toBe('limit-exceeded');
  });
  it('a grammar that really blows up is still stopped quickly', () => {
    const ambiguous = 'root ::= s\ns ::= "a" s t | "a" s u | "a"\nt ::= "a"?\nu ::= "b"?';
    const t0 = Date.now();
    expect(match(compile(parse(ambiguous)), 'a'.repeat(60)).status).toBe('limit-exceeded');
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});

describe('compiled grammar size', () => {
  // 520 bytes of grammar that used to unroll into a million elements (about 150 MB)
  const big = 'root ::= "' + 'a'.repeat(500) + '"{2000}\n';
  const sizeError = (src: string) => {
    try {
      compile(parse(src));
    } catch (e) {
      return e instanceof GrammarError ? e.diagnostics : null;
    }
    return null;
  };
  it('compile refuses a grammar that unrolls past 200,000 elements, quickly', () => {
    const t0 = Date.now();
    const d = sizeError(big);
    expect(d).not.toBeNull();
    expect(d![0]).toMatchObject({ severity: 'error', kind: 'too-large' });
    expect(d![0]!.message).toMatch(/200,000/);
    expect(d![0]!.span.start.line).toBe(1);
    expect(Date.now() - t0).toBeLessThan(1000);
  });
  it('also catches bounded ranges, which create one rule per extra copy', () => {
    expect(sizeError('root ::= "' + 'a'.repeat(300) + '"{1,1000}\n')).not.toBeNull();
  });
  it('a repeated group or rule reference is one element per copy, so it stays small', () => {
    expect(sizeError('root ::= ("' + 'a'.repeat(300) + '" "b"){600}\nx ::= root\n')).toBeNull();
  });
  it('ordinary large-ish repetition is still fine', () => {
    expect(sizeError('root ::= "a"{2000}\n')).toBeNull();
    expect(sizeError('root ::= [a-z]{1,2000}\n')).toBeNull();
    expect(sizeError('root ::= ("ab" [0-9]{1,20}){1,50}\n')).toBeNull();
  });
  it('check() reports the size error as a diagnostic and gives no compiled grammar', () => {
    const r = check(parse(big));
    expect(r.compiled).toBeNull();
    expect(r.diagnostics.map((d) => d.kind)).toEqual(['too-large']);
    expect(check(parse('root ::= "a"\n')).compiled).not.toBeNull();
  });
  it('the CLI exits 2 on it, even without a text to match', () => {
    const r = cli({ 'big.gbnf': big }, 'check', 'big.gbnf');
    expect(r.code).toBe(2);
    expect(r.err).toContain('too-large');
    const j = cli({ 'big.gbnf': big }, 'check', 'big.gbnf', '--json');
    expect(j.code).toBe(2);
    expect(JSON.parse(j.out).grammar.ok).toBe(false);
  });
});

describe('terminal safety: no raw control or bidi characters in anything the tools print', () => {
  // C0 (except the newline between output lines), DEL, C1, bidi and invisible formatting characters, noncharacters
  const unsafe = /[\u{0}-\u{9}\u{b}-\u{1f}\u{7f}-\u{9f}\u{61c}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{2069}\u{feff}\u{fdd0}-\u{fdef}\u{fffe}\u{ffff}\u{10ffff}\u{1fffe}]/u;
  const hostile = [0x1b, 0x202e, 0x2066, 0x200f, 0x9b, 0x7f, 0x10ffff, 0xfeff];
  const places = (c: string) => [
    'root ::= "a" ' + c + '[31mRED\n', // unexpected character after an item
    'root ::= ("a" ' + c + ')\n', // expecting ")" but found ...
    'root ::= "a"\nbad ' + c + ' ::= "b"\n', // expecting "::=" but found ...
    'root ::= "\\' + c + '"\n', // unknown escape
    'root ::= [a-' + c + '][' + c + '-a]\n', // reversed range warning (one of the two is reversed)
  ];
  it.each(hostile)('grammar messages escape U+%i', (cp) => {
    const c = String.fromCodePoint(cp);
    for (const src of places(c)) {
      const d = lint(parse(src));
      expect(d.length).toBeGreaterThan(0);
      for (const x of d) expect(x.message).not.toMatch(unsafe);
    }
  });
  it.each(hostile)('expected-set labels escape U+%i', (cp) => {
    const c = String.fromCodePoint(cp);
    const r = match(compile(parse('root ::= "' + c + '" [' + c + 'a-z]\n')), 'q');
    expect(r.status).toBe('rejected');
    for (const x of [...r.expected, ...r.rules, ...r.context]) expect(x).not.toMatch(unsafe);
  });
  it.each(hostile)('the CLI prints nothing unsafe for a hostile grammar file or text U+%i', (cp) => {
    const c = String.fromCodePoint(cp);
    for (const src of places(c)) {
      const r = cli({ 'g.gbnf': src }, 'check', 'g.gbnf');
      expect(r.err + r.out).not.toMatch(unsafe);
    }
    const r = cli({ 'g.gbnf': 'root ::= "a"\n' }, 'check', 'g.gbnf', '--text', c);
    expect(r.code).toBe(1);
    expect(r.out).not.toMatch(unsafe);
    expect(r.out).toContain('unexpected "');
  });
  it('ordinary text is unchanged', () => {
    const r = cli({ 'g.gbnf': 'root ::= "a"\n' }, 'check', 'g.gbnf', '--text', 'é"');
    expect(r.out).toContain('unexpected "é"');
  });
});

describe('small fixes', () => {
  it('a UTF-8 byte order mark at the start of a grammar file is ignored', () => {
    const r = cli({ 'g.gbnf': '\u{feff}root ::= "a"\n' }, 'check', 'g.gbnf', '--text', 'a');
    expect(r.code).toBe(0);
  });
  it('the third-party notice for the bundled diagram library ships with the page', () => {
    const notice = readFileSync(join(__dirname, '..', 'public', 'THIRD-PARTY-NOTICES.txt'), 'utf8');
    expect(notice).toContain('railroad-diagrams');
    expect(notice).toContain('Tab Atkins');
    expect(notice).toContain('Permission is hereby granted');
  });
});
