// Hand-written GBNF parser. It mirrors the llama.cpp parser (src/llama-grammar.cpp, llama_grammar_parser)
// including its whitespace/newline rules, but keeps source positions and recovers after a syntax error
// (it skips to the next line that looks like "name ::=") so that several errors can be reported at once.
import { makePosFn, quoteChar, showChar } from './types';
import type { Alt, Diagnostic, Grammar, Item, Pos, Rule, Seq, Span } from './types';

/** Same value as MAX_REPETITION_THRESHOLD in llama.cpp. */
export const MAX_REPETITION_THRESHOLD = 2000;
const MAX_NESTING = 200;
/** Most rules one grammar may define. llama.cpp has no limit; this keeps hostile files from exhausting time and memory. */
export const MAX_RULES = 10_000;
/** Deepest AST nesting. Groups and stacked repetition operators ("a???") both count, so every recursive walk is bounded. */
export const MAX_DEPTH = 500;

class ParseError extends Error {
  constructor(
    readonly offset: number,
    message: string,
    readonly length = 1,
  ) {
    super(message);
  }
}

const isDigit = (c: string) => c >= '0' && c <= '9';
const isWord = (c: string) =>
  (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '-' || isDigit(c);
const isHex = (c: string) => isDigit(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');

export function parse(source: string): Grammar {
  const posAt = makePosFn(source);
  const n = source.length;
  let i = 0;
  let depth = 0;
  // Mirrors llama.cpp's symbol table size: named symbols plus every synthesized rule. Only used to
  // reproduce its "repetition too large" limit exactly.
  const names = new Set<string>();
  let generated = 0;
  const symCount = () => names.size + generated;
  // nesting height of every item built so far (a leaf is 1)
  const heights = new Map<Item, number>();
  const heightOf = (it: Item) => heights.get(it) ?? 1;
  const tooDeep = (offset: number, length: number): never =>
    fail(offset, `expression is nested more than ${MAX_DEPTH} deep (groups and stacked repetition operators such as "??" both count)`, length);

  const ch = (k = i) => (k < n ? source[k]! : '');
  /** the character at the cursor, quoted and escaped so it is safe to put in a message */
  const found = (k = i): string => quoteChar(source.slice(k, k + 2));
  const span = (a: number, b: number): Span => ({ start: posAt(a), end: posAt(b) });
  const fail = (offset: number, msg: string, length = 1): never => {
    throw new ParseError(offset, msg, length);
  };

  function parseSpace(newlineOk: boolean): void {
    for (;;) {
      const c = ch();
      if (c === '#') {
        while (i < n && ch() !== '\r' && ch() !== '\n') i++;
      } else if (c === ' ' || c === '\t' || (newlineOk && (c === '\r' || c === '\n'))) {
        i++;
      } else return;
    }
  }

  function parseName(): string {
    const s = i;
    while (i < n && isWord(ch())) i++;
    if (i === s) fail(s, 'expecting a rule name (letters, digits and "-")');
    return source.slice(s, i);
  }

  function parseHex(size: number): number {
    const s = i;
    let v = 0;
    for (let k = 0; k < size; k++) {
      if (!isHex(ch(s + k))) fail(s - 2, `expecting ${size} hex digits after the escape`, 2 + k);
      v = v * 16 + parseInt(ch(s + k), 16);
    }
    i = s + size;
    if (v > 0x10ffff) fail(s - 2, 'code point is above U+10FFFF', 2 + size);
    return v;
  }

  /** One (possibly escaped) character inside "..." or [...]. */
  function parseChar(): number {
    if (ch() === '\\') {
      const e = ch(i + 1);
      switch (e) {
        case 'x':
          i += 2;
          return parseHex(2);
        case 'u':
          i += 2;
          return parseHex(4);
        case 'U':
          i += 2;
          return parseHex(8);
        case 't':
          i += 2;
          return 9;
        case 'r':
          i += 2;
          return 13;
        case 'n':
          i += 2;
          return 10;
        case '\\':
        case '"':
        case '[':
        case ']':
        case '-':
          i += 2;
          return e.charCodeAt(0);
        default:
          return fail(i, e ? `unknown escape "\\${showChar(source.codePointAt(i + 1)!)}"` : 'unexpected end of input after backslash', 2);
      }
    }
    if (i >= n) fail(i, 'unexpected end of input');
    const cp = source.codePointAt(i)!;
    i += cp > 0xffff ? 2 : 1;
    return cp;
  }

  function parseAlternates(nested: boolean): Alt {
    const start = i;
    const alts = [parseSequence(nested)];
    while (ch() === '|') {
      i++;
      parseSpace(true);
      alts.push(parseSequence(nested));
    }
    return { alts, span: span(start, Math.max(start, alts[alts.length - 1]!.span.end.offset)) };
  }

  function parseSequence(nested: boolean): Seq {
    const start = i;
    let end = i; // end of the last item, before trailing whitespace
    const items: Item[] = [];
    let nPrev = 1; // llama.cpp's n_prev_rules for the last item

    const repeat = (min: number, max: number | null, op: string, opStart: number): void => {
      const prev = items[items.length - 1];
      if (
        !prev ||
        (prev.kind === 'lit' && prev.chars.length === 0) ||
        (prev.kind === 'class' && prev.ranges.length === 0) ||
        (prev.kind === 'repeat' && prev.max === 0)
      ) {
        fail(opStart, `"${op}" needs a preceding item to repeat`, op.length);
      }
      if (max !== null && max < min) fail(opStart, `invalid repetition {${min},${max}}: maximum is below minimum`, op.length);
      let total = 1;
      if (max !== null && max > 0) total = max;
      else if (min > 0) total = min;
      if (nPrev * total > MAX_REPETITION_THRESHOLD) {
        fail(opStart, 'repetition is too large: llama.cpp rejects this (reduce the counts or the repeated expression)', op.length);
      }
      generated += max === null ? 1 : max - min;
      nPrev *= total;
      const p = items.pop()!;
      if (heightOf(p) + 1 > MAX_DEPTH) tooDeep(opStart, op.length);
      const rep: Item = { kind: 'repeat', item: p, min, max, op, span: span(p.span.start.offset, end) };
      heights.set(rep, heightOf(p) + 1);
      items.push(rep);
    };

    const push = (item: Item): void => {
      items.push(item);
      nPrev = 1;
    };

    while (i < n) {
      const c = ch();
      const s = i;
      if (c === '"') {
        i++;
        const chars: number[] = [];
        while (ch() !== '"') {
          if (i >= n) fail(s, 'unterminated string literal');
          chars.push(parseChar());
        }
        i++;
        end = i;
        push({ kind: 'lit', chars, span: span(s, end) });
        parseSpace(nested);
      } else if (c === '[') {
        i++;
        let negated = false;
        if (ch() === '^') {
          negated = true;
          i++;
        }
        const ranges: [number, number][] = [];
        while (ch() !== ']') {
          if (i >= n) fail(s, 'unterminated character class');
          const lo = parseChar();
          if (ch() === '-' && ch(i + 1) !== ']') {
            if (i + 1 >= n) fail(s, 'unterminated character class');
            i++;
            ranges.push([lo, parseChar()]);
          } else ranges.push([lo, lo]);
        }
        i++;
        end = i;
        push({ kind: 'class', negated, ranges, span: span(s, end) });
        parseSpace(nested);
      } else if (c === '<' || c === '!') {
        let negated = false;
        if (c === '!') {
          negated = true;
          i++;
          if (ch() !== '<') fail(i, 'expecting "<" after "!"');
        }
        const ts = i;
        while (i < n && ch() !== '>') {
          if (ch() === '\n') break;
          i++;
        }
        if (ch() !== '>') fail(s, 'unterminated token, expecting ">"');
        i++;
        end = i;
        push({ kind: 'token', text: source.slice(ts, i), negated, span: span(s, end) });
        parseSpace(nested);
      } else if (isWord(c)) {
        const name = parseName();
        end = i;
        names.add(name);
        push({ kind: 'ref', name, span: span(s, end) });
        parseSpace(nested);
      } else if (c === '(') {
        if (++depth > MAX_NESTING) fail(s, `groups are nested more than ${MAX_NESTING} deep`);
        i++;
        parseSpace(true);
        const before = symCount();
        generated++;
        const body = parseAlternates(true);
        const nested2 = Math.max(1, symCount() - before);
        if (i >= n) fail(s, 'unclosed "(": expecting a matching ")"');
        if (ch() !== ')') fail(i, `expecting ")" but found ${found()}`);
        i++;
        depth--;
        end = i;
        const group: Item = { kind: 'group', body, span: span(s, end) };
        const h = 1 + Math.max(0, ...body.alts.flatMap((q) => q.items.map(heightOf)));
        if (h > MAX_DEPTH) tooDeep(s, 1);
        heights.set(group, h);
        items.push(group);
        nPrev = nested2;
        parseSpace(nested);
      } else if (c === '.') {
        i++;
        end = i;
        push({ kind: 'any', span: span(s, end) });
        parseSpace(nested);
      } else if (c === '*' || c === '+' || c === '?') {
        i++;
        end = i;
        repeat(c === '+' ? 1 : 0, c === '?' ? 1 : null, c, s);
        parseSpace(nested);
      } else if (c === '{') {
        i++;
        parseSpace(nested);
        const readInt = (): number => {
          const a = i;
          while (isDigit(ch())) i++;
          return Number(source.slice(a, i));
        };
        if (!isDigit(ch())) fail(i, 'expecting a number after "{"');
        const min = readInt();
        parseSpace(nested);
        let max: number | null = null;
        if (ch() === '}') {
          max = min;
          i++;
        } else if (ch() === ',') {
          i++;
          parseSpace(nested);
          if (isDigit(ch())) {
            max = readInt();
            parseSpace(nested);
          }
          if (ch() !== '}') fail(i, 'expecting "}" to close the repetition');
          i++;
        } else fail(i, 'expecting "," or "}" in the repetition');
        end = i;
        if (min > MAX_REPETITION_THRESHOLD) fail(s, 'repetition count exceeds llama.cpp limit of ' + MAX_REPETITION_THRESHOLD, end - s);
        if (max !== null && max > MAX_REPETITION_THRESHOLD) max = null; // llama.cpp quietly treats this as unbounded
        repeat(min, max, source.slice(s, end), s);
        parseSpace(nested);
      } else break;
    }
    return { items, span: span(start, end) };
  }

  function parseRule(): Rule {
    const s = i;
    const name = parseName();
    const nameEnd = i;
    parseSpace(false);
    if (!(ch() === ':' && ch(i + 1) === ':' && ch(i + 2) === '=')) {
      fail(i, i >= n || ch() === '\n' || ch() === '\r' ? 'expecting "::=" after the rule name' : `expecting "::=" but found ${found()}`);
    }
    i += 3;
    parseSpace(true);
    names.add(name);
    const body = parseAlternates(false);
    const end = i;
    if (ch() === '\r') i += ch(i + 1) === '\n' ? 2 : 1;
    else if (ch() === '\n') i++;
    else if (i < n) fail(i, `unexpected ${found()}, expecting a newline or the end of the rule`);
    parseSpace(true);
    return { name, nameSpan: span(s, nameEnd), body, span: span(s, Math.max(end, nameEnd)) };
  }

  const rules: Rule[] = [];
  const diagnostics: Diagnostic[] = [];
  const ruleStart = /^[ \t]*[A-Za-z0-9-]+[ \t]*::=/;

  parseSpace(true);
  while (i < n) {
    if (rules.length >= MAX_RULES) {
      diagnostics.push({ severity: 'error', kind: 'syntax-error', message: `the grammar has more than ${MAX_RULES.toLocaleString('en-US')} rules; gbnf-scope stops reading here`, span: span(i, Math.min(n, i + 1)) });
      break;
    }
    try {
      rules.push(parseRule());
    } catch (e) {
      if (!(e instanceof ParseError)) throw e;
      const end = Math.min(n, e.offset + Math.max(1, e.length));
      diagnostics.push({ severity: 'error', kind: 'syntax-error', message: e.message, span: span(e.offset, end) });
      // Recover: skip the rest of the current line, then every line that does not start a new rule.
      depth = 0;
      i = e.offset;
      while (i < n && ch() !== '\n' && ch() !== '\r') i++;
      while (i < n) {
        if (ch() === '\r' && ch(i + 1) === '\n') i++;
        i++;
        const lineEnd = source.slice(i).search(/[\r\n]/);
        const line = lineEnd < 0 ? source.slice(i) : source.slice(i, i + lineEnd);
        if (ruleStart.test(line)) break;
        i += line.length;
      }
      parseSpace(true);
    }
  }
  return { source, rules, diagnostics };
}

export type { Pos };
