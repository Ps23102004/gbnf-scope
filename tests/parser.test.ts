import { describe, expect, it } from 'vitest';
import { parse } from '../src/core/parser';
import type { Item } from '../src/core/types';
import { grammarNames, readGrammar } from './fixtures';

describe('vendored llama.cpp grammars', () => {
  it('finds all 8 vendored grammars', () => {
    expect(grammarNames).toEqual(['arithmetic', 'c', 'chess', 'english', 'japanese', 'json', 'json_arr', 'list']);
  });
  it.each(grammarNames)('%s parses with zero errors', (name) => {
    const g = parse(readGrammar(name));
    expect(g.diagnostics).toEqual([]);
    expect(g.rules.length).toBeGreaterThan(0);
  });
  it('json.gbnf has the expected rule names in order', () => {
    expect(parse(readGrammar('json')).rules.map((r) => r.name)).toEqual([
      'root', 'value', 'object', 'array', 'string', 'number', 'ws',
    ]);
  });
});

const rule = (src: string, name = 'root') => parse(src).rules.find((r) => r.name === name)!;
const items = (src: string): Item[] => rule(src).body.alts[0]!.items;

describe('AST shape', () => {
  it('parses literals with every escape form into code points', () => {
    const [lit] = items('root ::= "a\\n\\t\\r\\"\\\\\\x41\\u00e9\\U0001F600é"');
    expect(lit).toMatchObject({ kind: 'lit' });
    expect((lit as { chars: number[] }).chars).toEqual([97, 10, 9, 13, 34, 92, 0x41, 0xe9, 0x1f600, 0xe9]);
  });
  it('parses classes, negation, ranges and a trailing dash', () => {
    const [c] = items('root ::= [^a-c_\\]-]');
    expect(c).toMatchObject({ kind: 'class', negated: true, ranges: [[97, 99], [95, 95], [93, 93], [45, 45]] });
  });
  it('parses escaped ranges like [\\x00-\\x1F]', () => {
    expect(items('root ::= [\\x00-\\x1F]')[0]).toMatchObject({ ranges: [[0, 31]] });
  });
  it('parses any-char, refs and groups', () => {
    const its = items('root ::= . a ("x" | "y")');
    expect(its.map((i) => i.kind)).toEqual(['any', 'ref', 'group']);
  });
  it('parses alternation, including an empty first alternative', () => {
    const r = rule('ws ::= | " " | "\\n"', 'ws');
    expect(r.body.alts.map((a) => a.items.length)).toEqual([0, 1, 1]);
  });
  it.each([
    ['*', 0, null], ['+', 1, null], ['?', 0, 1], ['{3}', 3, 3], ['{2,}', 2, null], ['{2,5}', 2, 5], ['{ 2 , 5 }', 2, 5],
  ])('repetition %s', (op, min, max) => {
    const [r] = items('root ::= "a"' + op);
    expect(r).toMatchObject({ kind: 'repeat', min, max });
  });
  it('repeats a whole literal, not its last character', () => {
    expect(items('root ::= "ab"*')[0]).toMatchObject({ kind: 'repeat', item: { kind: 'lit' } });
  });
  it('treats a repetition above 2000 as unbounded like llama.cpp', () => {
    expect(items('root ::= "a"{1,5000}')[0]).toMatchObject({ min: 1, max: null });
  });
  it('parses tokens without crashing', () => {
    expect(items('root ::= <[123]> !<think>').map((i) => i.kind)).toEqual(['token', 'token']);
  });
  it('allows newlines after ::= and after |, and inside groups', () => {
    const g = parse('root ::=\n  "a" |\n  "b"\nother ::= (\n "x"\n "y"\n)\n');
    expect(g.diagnostics).toEqual([]);
    expect(g.rules.map((r) => r.name)).toEqual(['root', 'other']);
    expect(g.rules[0]!.body.alts).toHaveLength(2);
  });
  it('does not continue a rule onto the next line without |', () => {
    expect(parse('root ::= "a"\n  "b"\n').diagnostics[0]).toMatchObject({ span: { start: { line: 2 } } });
  });
  it('skips # comments, including at the end of a rule and inside groups', () => {
    const g = parse('# top\nroot ::= "a" # tail\n  # c\nx ::= ( "b" # in group\n )\n');
    expect(g.diagnostics).toEqual([]);
    expect(g.rules).toHaveLength(2);
  });
  it('accepts CRLF line endings and no final newline', () => {
    expect(parse('root ::= a\r\na ::= "x"').diagnostics).toEqual([]);
  });
  it('records positions', () => {
    const g = parse('root ::= a\n  b ::= "x"\n');
    expect(g.rules[1]!.nameSpan.start).toEqual({ offset: 13, line: 2, col: 3 });
  });
  it('accepts upper case, digits and dashes in names', () => {
    expect(parse('A-1 ::= "x"\n9 ::= A-1').rules.map((r) => r.name)).toEqual(['A-1', '9']);
  });
  it('an empty grammar has no rules and no syntax errors', () => {
    expect(parse('  # nothing\n\n')).toMatchObject({ rules: [], diagnostics: [] });
  });
});

const malformed: [string, string, number][] = [
  ['unterminated string', 'root ::= a\na ::= "abc\n', 2],
  ['missing ::=', 'root = "a"\n', 1],
  ['second rule has no ::=', 'root ::= "a"\nbad line here\nfoo ::= "b"\n', 2],
  ['unclosed group', 'root ::= a\na ::= ("x" | "y"\n', 2],
  ['stray close paren', 'root ::= "a" )\n', 1],
  ['unterminated class', 'root ::= a\na ::= "x"\nb ::= [a-z\n', 3],
  ['repetition without an item', 'root ::= *\n', 1],
  ['repetition after empty string', 'root ::= ""*\n', 1],
  ['brace without a number', 'root ::= "a"{x}\n', 1],
  ['brace never closed', 'root ::= "a"{2,3\n', 1],
  ['unknown escape', 'a ::= "x"\nroot ::= "\\q"\n', 2],
  ['short hex escape', 'root ::= "\\x4"\n', 1],
  ['maximum below minimum', 'root ::= "a"{3,1}\n', 1],
  ['rule without a name', '::= "a"\n', 1],
  ['quoted rule name', 'root ::= "a"\n"b" ::= "c"\n', 2],
  ['bang without token', 'root ::= !x\n', 1],
  ['unterminated token', 'root ::= <abc\n', 1],
  ['repetition count too large', 'root ::= "a"{5000}\n', 1],
  ['nested repetitions exceed the limit', 'root ::= ("a"{0,1000}){0,5}\n', 1],
  ['code point above U+10FFFF', 'root ::= "\\UFFFFFFFF"\n', 1],
];

describe('syntax errors are reported on the right line', () => {
  it('has at least 12 malformed cases', () => expect(malformed.length).toBeGreaterThanOrEqual(12));
  it.each(malformed)('%s', (_label, src, line) => {
    const d = parse(src).diagnostics;
    expect(d.length).toBeGreaterThanOrEqual(1);
    expect(d[0]).toMatchObject({ severity: 'error', kind: 'syntax-error' });
    expect(d[0]!.span.start.line).toBe(line);
  });
  it('recovers and reports a later error on its own line', () => {
    const g = parse('a ::= *\nb ::= "y"\nc ::= )\nd ::= "z"\n');
    expect(g.diagnostics.map((d) => d.span.start.line)).toEqual([1, 3]);
    expect(g.rules.map((r) => r.name)).toEqual(['b', 'd']);
  });
  it('reports the column of the offending character', () => {
    expect(parse('root ::= "a" )\n').diagnostics[0]!.span.start.col).toBe(14);
  });
  it('survives absurd nesting without overflowing the stack', () => {
    const d = parse('root ::= ' + '('.repeat(5000) + '"a"').diagnostics;
    expect(d[0]!.message).toMatch(/nested/);
  });
});
