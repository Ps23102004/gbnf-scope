import { describe, expect, it } from 'vitest';
import { compile, match } from '../src/core/matcher';
import { parse } from '../src/core/parser';
import { loadCases, parseValidatorOutput } from './cases';
import type { Case } from './cases';
import { readGrammar } from './fixtures';

const cases = loadCases();
const compiled = new Map<string, ReturnType<typeof compile>>();
const verdict = (c: Case) => {
  if (!compiled.has(c.grammar)) compiled.set(c.grammar, compile(parse(readGrammar(c.grammar))));
  return match(compiled.get(c.grammar)!, c.text);
};

describe('fixture cases (fixtures/cases)', () => {
  it('has a healthy number of cases', () => {
    expect(cases.filter((c) => c.kind === 'accept').length).toBeGreaterThanOrEqual(40);
    expect(cases.filter((c) => c.kind === 'reject').length).toBeGreaterThanOrEqual(40);
  });
  it.each(cases.filter((c) => c.kind === 'accept'))('$grammar accepts $text', (c) => {
    expect(verdict(c).status).toBe('accepted');
  });
  it.each(cases.filter((c) => c.kind === 'reject'))('$grammar rejects $text at $offset', (c) => {
    expect(verdict(c)).toMatchObject({ status: 'rejected', offset: c.offset });
  });
  it.each(cases.filter((c) => c.kind === 'incomplete'))('$grammar: $text is incomplete', (c) => {
    expect(verdict(c)).toMatchObject({ status: 'incomplete', offset: Array.from(c.text).length });
  });
});

describe('validator output parser', () => {
  it('reads the three verdicts', () => {
    expect(parseValidatorOutput('Input string is valid according to the grammar.\n')).toMatchObject({ status: 'accepted' });
    expect(parseValidatorOutput("Input string is invalid according to the grammar.\nError: Unexpected character '}' at position 10\n")).toEqual({ status: 'rejected', offset: 10 });
    expect(parseValidatorOutput('Input string is invalid according to the grammar.\nError: Unexpected end of input at position 5\n')).toEqual({ status: 'incomplete', offset: 5 });
  });
  it('throws on anything else', () => {
    expect(() => parseValidatorOutput('Failed to initialize llama_grammar')).toThrow(/unrecognised/);
  });
});
