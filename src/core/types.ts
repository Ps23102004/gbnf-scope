// Shared types for the GBNF parser, linter, matcher and sample generator. Pure data, no DOM.

/** Source position. `offset` is a UTF-16 index into the source; `line` and `col` are 1-based (col counts UTF-16 units). */
export interface Pos {
  offset: number;
  line: number;
  col: number;
}

export interface Span {
  start: Pos;
  end: Pos;
}

export type Severity = 'error' | 'warning';

export type DiagnosticKind =
  | 'syntax-error'
  | 'missing-root'
  | 'undefined-rule'
  | 'left-recursion'
  | 'unused-rule'
  | 'unsupported'
  | 'duplicate-rule'
  | 'empty-class'
  | 'too-large';

export interface Diagnostic {
  severity: Severity;
  kind: DiagnosticKind;
  message: string;
  span: Span;
}

// ---- AST ----

/** A string literal such as "abc". An empty literal matches the empty string. */
export interface Lit {
  kind: 'lit';
  chars: number[]; // code points
  span: Span;
}

/** [a-z] or [^a-z]. ranges are inclusive [lo, hi] code point pairs (a single char is [c, c]). */
export interface CharClass {
  kind: 'class';
  negated: boolean;
  ranges: [number, number][];
  span: Span;
}

/** The . wildcard (any single code point). */
export interface AnyChar {
  kind: 'any';
  span: Span;
}

export interface Ref {
  kind: 'ref';
  name: string;
  span: Span;
}

/** <[123]> or <name> (llama.cpp token matching). Parsed, but flagged as unsupported by the linter. */
export interface Token {
  kind: 'token';
  text: string; // as written, without a leading "!"
  negated: boolean;
  span: Span;
}

export interface Group {
  kind: 'group';
  body: Alt;
  span: Span;
}

/** item{min,max}. max === null means unbounded. */
export interface Repeat {
  kind: 'repeat';
  item: Item;
  min: number;
  max: number | null;
  /** the operator as written: "*", "+", "?" or "{m,n}" */
  op: string;
  span: Span;
}

export type Item = Lit | CharClass | AnyChar | Ref | Token | Group | Repeat;

export interface Seq {
  items: Item[];
  span: Span;
}

export interface Alt {
  alts: Seq[];
  span: Span;
}

export interface Rule {
  name: string;
  nameSpan: Span;
  body: Alt;
  span: Span;
}

export interface Grammar {
  source: string;
  rules: Rule[];
  /** syntax errors found while parsing (parsing recovers at the next rule) */
  diagnostics: Diagnostic[];
}

/**
 * A code point as safe, printable text for messages, labels and terminals. Control characters, bidirectional and
 * invisible formatting characters, line separators, surrogates and noncharacters are written as escapes in the
 * same forms GBNF accepts (hex with x, u or U); everything else is shown as it is.
 */
export function showChar(c: number): string {
  if (c === 10) return '\\n';
  if (c === 9) return '\\t';
  if (c === 13) return '\\r';
  if (c < 0x100 && (c < 32 || (c >= 0x7f && c < 0xa0))) return '\\x' + c.toString(16).padStart(2, '0');
  if (
    c === 0x61c || (c >= 0x200b && c <= 0x200f) || (c >= 0x2028 && c <= 0x202e) || (c >= 0x2060 && c <= 0x2069) ||
    c === 0xfeff || (c >= 0xd800 && c <= 0xdfff) || (c >= 0xfdd0 && c <= 0xfdef) || (c & 0xfffe) === 0xfffe
  ) {
    return c > 0xffff ? '\\U' + c.toString(16).padStart(8, '0') : '\\u' + c.toString(16).padStart(4, '0');
  }
  return String.fromCodePoint(c);
}

/** A double-quoted, safe rendering of the first code point of s ("" for an empty string). */
export function quoteChar(s: string): string {
  const c = s.codePointAt(0);
  if (c === undefined) return '""';
  return '"' + (c === 34 ? '\\"' : c === 92 ? '\\\\' : showChar(c)) + '"';
}

/** Builds a fast offset to {line, col} lookup for one source text. \n, \r\n and a lone \r each end a line. */
export function makePosFn(source: string): (offset: number) => Pos {
  const starts: number[] = [0];
  for (let i = 0; i < source.length; i++) {
    const c = source.charCodeAt(i);
    if (c === 10) starts.push(i + 1);
    else if (c === 13) {
      if (source.charCodeAt(i + 1) === 10) i++;
      starts.push(i + 1);
    }
  }
  return (offset: number): Pos => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { offset, line: lo + 1, col: offset - starts[lo]! + 1 };
  };
}
