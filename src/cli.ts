// gbnf-scope check <grammar.gbnf> [--text <string> | --file <path>] [--json]
// Exit codes: 0 grammar is clean and (if text was given) accepted, 1 text rejected or incomplete,
// 2 the grammar has errors, a work limit was exceeded (neither accepted nor rejected), or the command line / files
// could not be used.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { check, match } from './core/matcher';
import type { MatchResult } from './core/matcher';
import { parse } from './core/parser';
import { quoteChar } from './core/types';
import type { Diagnostic } from './core/types';

export interface IO {
  out: (s: string) => void;
  err: (s: string) => void;
  readFile: (path: string) => string;
}

const USAGE = `usage: gbnf-scope check <grammar.gbnf> [--text <string> | --file <path>] [--json]

  Checks a llama.cpp GBNF grammar and, optionally, whether a text matches it.
  --text <string>   text to match (used exactly as given)
  --file <path>     read the text to match from a file (a trailing newline counts)
  --json            print one JSON object instead of human readable output

exit codes: 0 ok / accepted, 1 text rejected or incomplete, 2 grammar has errors, a limit was exceeded, or bad usage
`;

const diag = (d: Diagnostic) => ({
  severity: d.severity,
  kind: d.kind,
  message: d.message,
  line: d.span.start.line,
  col: d.span.start.col,
  endLine: d.span.end.line,
  endCol: d.span.end.col,
});

function describeMatch(r: MatchResult, text: string): string {
  const cps = Array.from(text);
  const list = (xs: string[]) => (xs.length > 20 ? xs.slice(0, 20).join(' ') + ` ... and ${xs.length - 20} more` : xs.join(' '));
  switch (r.status) {
    case 'accepted':
      return `accepted: all ${cps.length} characters match`;
    case 'incomplete':
      return [`incomplete: all ${cps.length} characters match so far, but the grammar expects more`, `  next may be: ${list(r.expected)}`, `  while matching: ${r.rules.join(', ')}`].join('\n');
    case 'rejected':
      return [`rejected at offset ${r.offset}: unexpected ${quoteChar(cps[r.offset] ?? '')}`, `  expected one of: ${list(r.expected)}`, `  while matching: ${r.rules.join(', ')}`].join('\n');
    case 'limit-exceeded':
      return 'limit exceeded: ' + (r.message ?? '');
  }
}

/** Runs the CLI. Any unexpected internal error is one line on stderr and exit 2, never a stack trace. */
export function run(argv: string[], io: IO): number {
  try {
    return runCheck(argv, io);
  } catch (e) {
    io.err(`error: internal error: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}\n`);
    return 2;
  }
}

function runCheck(argv: string[], io: IO): number {
  const args = [...argv];
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    (args.length === 0 ? io.err : io.out)(USAGE);
    return args.length === 0 ? 2 : 0;
  }
  if (args.shift() !== 'check') {
    io.err('error: unknown command\n' + USAGE);
    return 2;
  }
  let grammarPath: string | undefined;
  let text: string | undefined;
  let file: string | undefined;
  let json = false;
  while (args.length) {
    const a = args.shift()!;
    if (a === '--json') json = true;
    else if (a === '--text' || a === '--file') {
      const v = args.shift();
      if (v === undefined) {
        io.err(`error: ${a} needs a value\n`);
        return 2;
      }
      if (a === '--text') text = v;
      else file = v;
    } else if (a.startsWith('--')) {
      io.err(`error: unknown option ${a}\n${USAGE}`);
      return 2;
    } else if (grammarPath === undefined) grammarPath = a;
    else {
      io.err(`error: unexpected argument ${a}\n`);
      return 2;
    }
  }
  if (grammarPath === undefined) {
    io.err('error: missing grammar file\n' + USAGE);
    return 2;
  }
  if (text !== undefined && file !== undefined) {
    io.err('error: use either --text or --file, not both\n');
    return 2;
  }

  let source: string;
  try {
    source = io.readFile(grammarPath);
    if (source.charCodeAt(0) === 0xfeff) source = source.slice(1); // byte order mark
    if (file !== undefined) text = io.readFile(file);
  } catch (e) {
    io.err(`error: ${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }

  const { diagnostics, compiled } = check(parse(source)); // includes the compiled-size limit, so it is reported even without a text
  const broken = compiled === null;
  let result: MatchResult | undefined;
  if (compiled && text !== undefined) result = match(compiled, text);

  if (json) {
    io.out(JSON.stringify({ grammar: { ok: !broken, diagnostics: diagnostics.map(diag) }, match: result ?? null }, null, 2) + '\n');
  } else {
    for (const d of diagnostics) io.err(`${grammarPath}:${d.span.start.line}:${d.span.start.col}: ${d.severity}: ${d.message} [${d.kind}]\n`);
    if (broken) io.err('grammar has errors\n');
    else if (result?.status === 'limit-exceeded') io.err(describeMatch(result, text ?? '') + '\n');
    else if (result && text !== undefined) io.out(describeMatch(result, text) + '\n');
    else io.out('grammar ok\n');
  }
  if (broken) return 2;
  if (result?.status === 'limit-exceeded') return 2; // not "rejected": the text was neither accepted nor refused
  return !result || result.status === 'accepted' ? 0 : 1;
}

function isMain(): boolean {
  try {
    return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  process.exitCode = run(process.argv.slice(2), {
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s),
    readFile: (p) => readFileSync(p, 'utf8'),
  });
}
