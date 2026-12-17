import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const readme = readFileSync(join(__dirname, '..', 'README.md'), 'utf8');

describe('README claims match what the repository itself shows', () => {
  it("does not say llama.cpp's validator gives no hint of the failure (tests/cases.ts parses its 'at position N' output)", () => {
    expect(readme).not.toMatch(/no hint of what was expected/);
    expect(readme).toMatch(/position of the first bad character/);
  });
  it('does not state agreement with llama.cpp as fact while the differential test has never run', () => {
    expect(readme).not.toMatch(/the same newline, escape and repetition rules as llama\.cpp/);
  });
});
