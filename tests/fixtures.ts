import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(__dirname, '..', 'fixtures', 'llama.cpp');
export const grammarNames = readdirSync(dir).filter((f) => f.endsWith('.gbnf')).map((f) => f.replace(/\.gbnf$/, '')).sort();
export const readGrammar = (name: string): string => readFileSync(join(dir, name + '.gbnf'), 'utf8');
