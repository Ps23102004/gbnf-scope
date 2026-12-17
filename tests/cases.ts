import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const casesDir = join(__dirname, '..', 'fixtures', 'cases');
export interface Case {
  grammar: string;
  kind: 'accept' | 'reject' | 'incomplete';
  text: string;
  /** reject only: expected offset of the first bad code point */
  offset?: number;
}

/** Cases live in fixtures/cases/<grammar>.<accept|reject|incomplete>.txt, one JSON value per line. */
export function loadCases(): Case[] {
  const out: Case[] = [];
  for (const f of readdirSync(casesDir).sort()) {
    const m = /^(.+)\.(accept|reject|incomplete)\.txt$/.exec(f);
    if (!m || !existsSync(join(casesDir, f))) continue;
    const lines = readFileSync(join(casesDir, f), 'utf8').split('\n').filter((l) => l !== '');
    for (const line of lines) {
      const v = JSON.parse(line) as string | [string, number];
      if (Array.isArray(v)) out.push({ grammar: m[1]!, kind: 'reject', text: v[0], offset: v[1] });
      else out.push({ grammar: m[1]!, kind: m[2] as Case['kind'], text: v });
    }
  }
  return out;
}

export type Verdict = { status: 'accepted' | 'incomplete' | 'rejected'; offset: number };

/** Reads the output of llama.cpp's test-gbnf-validator / llama-gbnf-validator. It always exits 0. */
export function parseValidatorOutput(out: string): Verdict {
  if (out.includes('Input string is valid according to the grammar')) return { status: 'accepted', offset: -1 };
  const m = /Error: (.*?) at position (\d+)/.exec(out);
  if (!m) throw new Error('unrecognised validator output: ' + out.slice(0, 200));
  return { status: m[1]!.startsWith('Unexpected end of input') ? 'incomplete' : 'rejected', offset: Number(m[2]) };
}
