import { describe, expect, it } from 'vitest';
import { GrammarError, compile, match, matchGrammar } from '../src/core/matcher';
import type { Limits, MatchResult } from '../src/core/matcher';
import { parse } from '../src/core/parser';
import { grammarNames, readGrammar } from './fixtures';

const compiled = new Map<string, ReturnType<typeof compile>>();
const run = (name: string, text: string): MatchResult => {
  if (!compiled.has(name)) compiled.set(name, compile(parse(readGrammar(name))));
  return match(compiled.get(name)!, text);
};
const inline = (src: string, text: string, limits?: Partial<Limits>): MatchResult =>
  match(compile(parse(src)), text, limits);

describe('every vendored grammar compiles', () => {
  it.each(grammarNames)('%s', (name) => {
    expect(() => compile(parse(readGrammar(name)))).not.toThrow();
  });
});

describe('json.gbnf accepts valid texts', () => {
  const valid = [
    '{}',
    '{"a":1}',
    '{"a":[1,2,{"b":null}]}',
    '{ "a": 1 }',
    '{"a":"x\\ny"}',
    '{"a":true,"b":false,"c":null}',
    '{"a":-1.5e3}',
    '{"a":[]}',
    '{"a":{}}',
    '{"a":"\\u00e9"}',
    '{"a":"é"}',
    '{"a":[[1],[2,3]]}',
    '{"k":"v","k2":{"n":[true,null]}}',
    '{\n  "a": 1\n}',
    '{"a":0.5}',
    '{"a":1,"b":2,"c":3}',
    '{"emoji":"😀"}',
    '{"a":1E+5}',
    '{"a":123456789}',
  ];
  it('has at least 15 cases', () => expect(valid.length).toBeGreaterThanOrEqual(15));
  it.each(valid)('accepts %j', (text) => {
    expect(run('json', text)).toMatchObject({ status: 'accepted', offset: Array.from(text).length });
  });
});

describe('json.gbnf rejects invalid texts at the right offset', () => {
  const invalid: [string, number][] = [
    ['{"a":[1,2,}', 10],
    ['[1,2]', 0],
    ['{"a" 1}', 5],
    ['{"a":01}', 6],
    ['{"a":1e10}', 8], // upstream quirk: only [1-9] may follow the first exponent digit
    ["{'a':1}", 1],
    ['{"a":tru}', 8],
    ['{"a":1,}', 7],
    ['{"a":"x"}}', 9],
    ['{"a":"x\\q"}', 8],
    ['{"a":"x\ny"}', 7], // a raw newline is not allowed inside a string
    ['{a:1}', 1],
    ['{"a":+1}', 5],
    ['{"a":.5}', 5],
    ['{"a":1.}', 7],
    ['{"a":nul}', 8],
    ['{"a":[1 2]}', 8],
    ['{"a":"\\u12G4"}', 10],
    ['{"a":1}x', 7],
    ['{"a":1 ,"b"}', 11],
    ['{"a":  1}', 6], // ws allows at most one space
    ['{"a":-}', 6],
  ];
  it('has at least 15 cases', () => expect(invalid.length).toBeGreaterThanOrEqual(15));
  it.each(invalid)('rejects %j at offset %i', (text, offset) => {
    const r = run('json', text);
    expect(r.status).toBe('rejected');
    expect(r.offset).toBe(offset);
    expect(r.expected.length).toBeGreaterThan(0);
  });
});

describe('verdict details', () => {
  it('incomplete: a valid prefix reports what may come next', () => {
    const r = run('json', '{"a":');
    expect(r.status).toBe('incomplete');
    expect(r.offset).toBe(5);
    expect(r.expected).toEqual(expect.arrayContaining(['"{"', '"["', '"\\""', '"-"', '[0-9]', '"t"', '"f"', '"n"', '" "', '"\\n"']));
  });
  it('incomplete: the empty text is a prefix of everything', () => {
    expect(run('json', '')).toMatchObject({ status: 'incomplete', offset: 0, expected: ['"{"'] });
  });
  it('rejected: reports the rules being matched and the nesting', () => {
    const r = run('json', '{"a":[1,2,}');
    expect(r.rules).toEqual(expect.arrayContaining(['ws', 'object', 'array', 'string', 'number', 'value']));
    expect(r.context).toEqual(expect.arrayContaining(['object', 'array']));
    expect(r.canEnd).toBe(false);
    expect(r.expected).not.toContain('end of input');
  });
  it('rejected after a complete match offers "end of input"', () => {
    const r = run('json', '{}x');
    expect(r).toMatchObject({ status: 'rejected', offset: 2, canEnd: true });
    expect(r.expected).toContain('end of input');
  });
  it('offsets count code points, not UTF-16 units', () => {
    expect(run('json', '{"😀":1}\u0001')).toMatchObject({ status: 'rejected', offset: 7 });
  });
  it('a literal reports the next character of the literal', () => {
    expect(run('json', '{"a":tr').expected).toEqual(['"u"']);
  });
});

describe('arithmetic.gbnf', () => {
  const ok = ['1=1\n', 'a=a\n', '1+2=3\n', 'x1_y+(2*3)=z\n', '1 +2 = 3\n', '1=1\n2=2\n', '(1)=1\n', 'a-b/c*d=e\n'];
  it.each(ok)('accepts %j', (t) => expect(run('arithmetic', t).status).toBe('accepted'));
  const bad: [string, number][] = [['1+=2\n', 2], ['A=1\n', 0], ['1==2\n', 2], ['1=2x\n', 3], ['(1=2\n', 2], ['1=2)\n', 3], ['=1\n', 0]];
  it.each(bad)('rejects %j at %i', (t, off) => expect(run('arithmetic', t)).toMatchObject({ status: 'rejected', offset: off }));
  it('is incomplete without the final newline', () => expect(run('arithmetic', '1=2').status).toBe('incomplete'));
});

describe('list.gbnf', () => {
  const ok = ['- a\n', '- a\n- b\n', '- hello world\n', '- é日本\n', '- x\n- y\n- z\n'];
  it.each(ok)('accepts %j', (t) => expect(run('list', t).status).toBe('accepted'));
  const bad: [string, number][] = [['a\n', 0], ['-a\n', 1], ['- \n', 2], ['- a\n-b\n', 5], ['- a\r\n', 3], ['* a\n', 0]];
  it.each(bad)('rejects %j at %i', (t, off) => expect(run('list', t)).toMatchObject({ status: 'rejected', offset: off }));
  it.each(['', '-', '- ', '- a'])('%j is incomplete', (t) => expect(run('list', t).status).toBe('incomplete'));
});

describe('other vendored grammars', () => {
  it('chess accepts a game and rejects a bad move', () => {
    expect(run('chess', '1. e4 e5\n2. Nf3 Nc6\n').status).toBe('accepted');
    expect(run('chess', '1. e4 e9\n')).toMatchObject({ status: 'rejected', offset: 7 });
  });
  it('c accepts a function and rejects a stray token', () => {
    expect(run('c', 'int main(){return 0;}').status).toBe('accepted');
    expect(run('c', 'int main(){return 0;}}')).toMatchObject({ status: 'rejected', offset: 21 });
  });
  it('japanese matches code points outside ASCII', () => {
    expect(run('japanese', 'こんにちは 世界').status).toBe('accepted');
    expect(run('japanese', 'こんにちは!')).toMatchObject({ status: 'rejected', offset: 5 });
  });
  it('english accepts punctuation classes with brackets in them', () => {
    expect(run('english', 'Hi, [you]! (ok) {x} a\\b').status).toBe('accepted');
  });
  it('json_arr requires the array layout', () => {
    expect(run('json_arr', '[\n1,\n2]').status).toBe('accepted');
    expect(run('json_arr', '[1]')).toMatchObject({ status: 'rejected', offset: 1 });
  });
});

describe('matcher semantics', () => {
  it('empty alternatives and nullable roots accept the empty text', () => {
    expect(inline('root ::= "a"?', '').status).toBe('accepted');
    expect(inline('root ::= | "a"', 'a').status).toBe('accepted');
  });
  it.each([
    ['root ::= "a"{3}', 'aaa', 'accepted'],
    ['root ::= "a"{3}', 'aa', 'incomplete'],
    ['root ::= "a"{3}', 'aaaa', 'rejected'],
    ['root ::= "a"{2,4}', 'aaaaa', 'rejected'],
    ['root ::= "a"{2,4}', 'aaaa', 'accepted'],
    ['root ::= "a"{2,}', 'aaaaaaaa', 'accepted'],
    ['root ::= "a"{0,2}', '', 'accepted'],
    ['root ::= ("ab")+', 'abab', 'accepted'],
    ['root ::= ("ab")+', 'aba', 'incomplete'],
    ['root ::= "ab"*', 'abab', 'accepted'],
  ] as const)('%s on %j is %s', (src, text, status) => expect(inline(src, text).status).toBe(status));
  it('negated classes and the wildcard', () => {
    expect(inline('root ::= [^a-c]+', 'xyz').status).toBe('accepted');
    expect(inline('root ::= [^a-c]+', 'xbz')).toMatchObject({ status: 'rejected', offset: 1 });
    expect(inline('root ::= .{3}', 'a\nb').status).toBe('accepted');
  });
  it('nested recursion tracks depth', () => {
    const g = 'root ::= "(" root ")" | "x"';
    expect(inline(g, '((x))').status).toBe('accepted');
    expect(inline(g, '((x)')).toMatchObject({ status: 'incomplete' });
    expect(inline(g, '((x)))')).toMatchObject({ status: 'rejected', offset: 5 });
  });
  it('shows classes and characters in the expected set', () => {
    expect(inline('root ::= [a-c] "\\n" [^x]', 'q').expected).toEqual(['[a-c]']);
    expect(inline('root ::= "a" [^x\\n]', 'a\n').expected).toEqual(['[^x\\n]']);
    expect(inline('root ::= "a" .', 'a\n').status).toBe('accepted'); // . matches a newline
  });
  it('refuses a grammar with errors', () => {
    expect(() => compile(parse('root ::= nope'))).toThrow(GrammarError);
    expect(() => matchGrammar(parse('root ::= <[1]>'), 'x')).toThrow(/unsupported/);
  });
  it('an empty class matches the empty string, as in llama.cpp (see docs/COMPAT.md)', () => {
    expect(inline('root ::= "a" [] "b"', 'ab').status).toBe('accepted');
  });
  it('recursion with no way to finish never accepts', () => {
    expect(inline('root ::= "a" root', 'aaa').status).toBe('incomplete');
  });
  it('uses the last definition of a duplicated rule', () => {
    expect(inline('root ::= "a"\nroot ::= "b"', 'b').status).toBe('accepted');
  });
});

describe('work cap', () => {
  // each "a" can push t or u on the stack, so the number of distinct stacks doubles per character
  const ambiguous = 'root ::= s\ns ::= "a" s t | "a" s u | "a"\nt ::= "a"?\nu ::= "b"?';
  it('returns limit-exceeded quickly instead of hanging', () => {
    const t0 = Date.now();
    const r = inline(ambiguous, 'a'.repeat(60));
    expect(r.status).toBe('limit-exceeded');
    expect(r.message).toMatch(/work limit/);
    expect(Date.now() - t0).toBeLessThan(1000);
  });
  it('the same grammar is fine on short input', () => {
    expect(inline(ambiguous, 'aaa').status).not.toBe('limit-exceeded');
  });
  it('maxSteps is honoured too', () => {
    expect(inline('root ::= "a"*', 'a'.repeat(100), { maxSteps: 50, maxStepsPerChar: 0 }).status).toBe('limit-exceeded');
  });
  it('plain repetition of 100000 characters stays linear', () => {
    const t0 = Date.now();
    expect(inline('root ::= [a-z]*', 'abc'.repeat(33333)).status).toBe('accepted');
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});
