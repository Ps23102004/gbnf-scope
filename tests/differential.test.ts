// Optional differential test against llama.cpp's own validator. It runs only when the binary is on PATH
// (llama-gbnf-validator, or test-gbnf-validator as it is called in newer llama.cpp trees) and is skipped otherwise.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compile, match } from '../src/core/matcher';
import { parse } from '../src/core/parser';
import { loadCases, parseValidatorOutput } from './cases';
import { grammarNames, readGrammar } from './fixtures';

const bin = ['llama-gbnf-validator', 'test-gbnf-validator'].find((b) => spawnSync(b, [], { encoding: 'utf8' }).error === undefined);

describe.skipIf(!bin)('differential: llama.cpp gbnf validator', () => {
  const dir = bin ? mkdtempSync(join(tmpdir(), 'gbnf-scope-')) : '';
  const grammarFile = (name: string) => {
    const p = join(dir, name + '.gbnf');
    writeFileSync(p, readGrammar(name));
    return p;
  };
  const validate = (g: string, text: string) => {
    const input = join(dir, 'input.txt');
    writeFileSync(input, text);
    return parseValidatorOutput(spawnSync(bin!, [grammarFile(g), input], { encoding: 'utf8' }).stdout);
  };

  it.each(loadCases().map((c) => [c.grammar, c.kind, c.text, c] as const))('%s %s %j', (g, _k, text) => {
    const ours = match(compile(parse(readGrammar(g))), text);
    const theirs = validate(g, text);
    expect(ours.status).toBe(theirs.status);
    if (ours.status !== 'accepted') expect(ours.offset).toBe(theirs.offset);
  });

  it('every vendored grammar loads in the validator', () => {
    for (const g of grammarNames) expect(() => validate(g, '')).not.toThrow();
  });

  it('cleanup', () => rmSync(dir, { recursive: true, force: true }));
});

describe('differential test setup', () => {
  it('is skipped, not failed, when the validator binary is missing', () => {
    // nothing to assert beyond the fact that this file loads without the binary
    expect(typeof bin === 'string' || bin === undefined).toBe(true);
  });
});
