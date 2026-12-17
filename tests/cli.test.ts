import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { run } from '../src/cli';

const fx = (n: string) => join(__dirname, '..', 'fixtures', 'llama.cpp', n + '.gbnf');
const files: Record<string, string> = {
  'left.gbnf': 'root ::= expr\nexpr ::= expr "+" "1" | "1"\n',
  'undefined.gbnf': 'root ::= nope\n',
  'warn.gbnf': 'root ::= "a"\nunused ::= "b"\n',
  'syntax.gbnf': 'root ::= (\n',
  'text.txt': '- a\n- b\n',
};
function cli(...argv: string[]) {
  let out = '';
  let err = '';
  const code = run(argv, {
    out: (s) => (out += s),
    err: (s) => (err += s),
    readFile: (p) => {
      if (p in files) return files[p]!;
      return readFileSync(p, 'utf8');
    },
  });
  return { code, out, err };
}

describe('exit codes', () => {
  it('0: clean grammar, text accepted', () => {
    const r = cli('check', fx('json'), '--text', '{"a":[1,2,{"b":null}]}');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^accepted/);
  });
  it('0: clean grammar, no text', () => {
    expect(cli('check', fx('json'))).toMatchObject({ code: 0, out: 'grammar ok\n' });
  });
  it('0: warnings alone do not fail the check', () => {
    const r = cli('check', 'warn.gbnf');
    expect(r.code).toBe(0);
    expect(r.err).toContain('warn.gbnf:2:1: warning');
  });
  it('1: text rejected', () => {
    const r = cli('check', fx('json'), '--text', '{"a":[1,2,}');
    expect(r.code).toBe(1);
    expect(r.out).toContain('rejected at offset 10');
    expect(r.out).toContain('expected one of');
  });
  it('1: text incomplete', () => {
    const r = cli('check', fx('json'), '--text', '{"a":');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^incomplete/);
  });
  it('2: left recursion names the rule', () => {
    const r = cli('check', 'left.gbnf');
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/left recursion: expr -> expr/);
    expect(r.err).toContain('left.gbnf:2:1: error');
  });
  it('2: undefined rule, even when text is given', () => {
    const r = cli('check', 'undefined.gbnf', '--text', 'x');
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
  });
  it('2: syntax error', () => {
    expect(cli('check', 'syntax.gbnf').code).toBe(2);
  });
  it('2: unreadable grammar file', () => {
    const r = cli('check', '/definitely/not/here.gbnf');
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/^error:/);
  });
});

describe('--file and usage errors', () => {
  it('--file reads the text, including the trailing newline', () => {
    expect(cli('check', fx('list'), '--file', 'text.txt').code).toBe(0);
  });
  it('--text is used exactly as given', () => {
    expect(cli('check', fx('list'), '--text', '- a').code).toBe(1);
  });
  it('--text and --file together are refused', () => {
    expect(cli('check', fx('list'), '--text', 'a', '--file', 'text.txt').code).toBe(2);
  });
  it.each([[[]], [['frob']], [['check']], [['check', 'a', 'b']], [['check', 'a', '--nope']], [['check', 'a', '--text']]])('bad usage %j exits 2', (argv) => {
    expect(cli(...argv).code).toBe(2);
  });
  it('--help exits 0 and prints usage on stdout', () => {
    expect(cli('--help')).toMatchObject({ code: 0 });
    expect(cli('--help').out).toContain('usage: gbnf-scope check');
  });
});

describe('--json shape', () => {
  it('rejected', () => {
    const r = cli('check', fx('json'), '--text', '{"a":[1,2,}', '--json');
    expect(r.code).toBe(1);
    const j = JSON.parse(r.out);
    expect(j.grammar).toEqual({ ok: true, diagnostics: [] });
    expect(j.match).toMatchObject({ status: 'rejected', offset: 10, canEnd: false });
    expect(j.match.expected.length).toBeGreaterThan(0);
    expect(Array.isArray(j.match.rules)).toBe(true);
    expect(Object.keys(j.match).sort()).toEqual(['canEnd', 'context', 'expected', 'offset', 'rules', 'status']);
  });
  it('incomplete', () => {
    const j = JSON.parse(cli('check', fx('json'), '--text', '{"a":', '--json').out);
    expect(j.match.status).toBe('incomplete');
    expect(j.match.offset).toBe(5);
  });
  it('accepted', () => {
    const j = JSON.parse(cli('check', fx('json'), '--text', '{}', '--json').out);
    expect(j.match).toMatchObject({ status: 'accepted', offset: 2, expected: [] });
  });
  it('grammar errors: diagnostics with positions, match is null', () => {
    const r = cli('check', 'left.gbnf', '--text', 'x', '--json');
    expect(r.code).toBe(2);
    const j = JSON.parse(r.out);
    expect(j.match).toBeNull();
    expect(j.grammar.ok).toBe(false);
    expect(j.grammar.diagnostics[0]).toMatchObject({ severity: 'error', kind: 'left-recursion', line: 2, col: 1 });
    expect(Object.keys(j.grammar.diagnostics[0]).sort()).toEqual(['col', 'endCol', 'endLine', 'kind', 'line', 'message', 'severity']);
  });
  it('no text: match is null and ok is true', () => {
    expect(JSON.parse(cli('check', fx('json'), '--json').out)).toEqual({ grammar: { ok: true, diagnostics: [] }, match: null });
  });
});
