# gbnf-scope

A debugger for llama.cpp GBNF grammars: paste a grammar, see it as railroad diagrams, type a test string, and find out exactly where it stops matching and which characters were allowed there. It runs entirely in the browser, and a small CLI does the same checks in CI.

<!-- Demo recording placeholder: record a 10-15 s screen capture of the built page (paste a grammar, type a string with a
     mistake so the failing character lights up with "expected one of ...", then fix it) and save it as docs/demo.gif. -->
> **Demo gif: placeholder.** To be recorded from the built page. Until then: [static screenshots](#screenshots) and a [terminal transcript](docs/cli-transcript.txt).

**Live demo:** https://<your-username>.github.io/gbnf-scope/ (placeholder: available after the repository is pushed and GitHub Pages is enabled)

## Screenshots

The JSON grammar from llama.cpp, a test string with a trailing comma, the failing character marked, and the diagrams for each rule (the light screenshot was taken from a copy of the built page with the dark colour scheme media query disabled):

| Light | Dark |
|---|---|
| ![gbnf-scope, light theme](docs/screenshots/ui-light.png) | ![gbnf-scope, dark theme](docs/screenshots/ui-dark.png) |

## What GBNF is and why it is painful to debug

GBNF is the grammar format llama.cpp uses to force a local model to produce structured output, such as valid JSON. You write rules like `root ::= "[" item ("," item)* "]"`, and at every step the sampler only allows tokens the grammar permits. When a grammar is wrong, the model does not fail loudly: it stalls, loops, or emits garbage, because the allowed set is empty or surprising. The only official checker is a C++ command-line tool (it needs a llama.cpp build). It reports the position of the first bad character, but not the set of characters that was expected there, the rules involved, or a picture of the grammar.

## Features

- **Parser** with line and column for every node. It follows llama.cpp's parser closely (newline, escape and repetition rules), but agreement with the real validator has not been confirmed; see [Compatibility](#compatibility-with-llamacpp).
- **Lint**: syntax errors, missing `root`, undefined rules, left recursion (direct, indirect, and through empty prefixes; llama.cpp rejects these), unused rules, duplicate rules, and an "unsupported" notice for token literals such as `<[123]>`.
- **Matcher** with three verdicts, working on Unicode code points:
  - **accepted**: the text is a complete match. `{"a":[1,2,{"b":null}]}` against `json.gbnf`.
  - **incomplete**: every character matched but the grammar expects more, and it tells you what may come next. `{"a":` is a valid prefix; next may be `"`, `{`, `[`, `-`, a digit, `t`, `f`, `n` or whitespace.
  - **rejected**: reports the 0-based code point offset of the first character that cannot be consumed, the set of characters or classes that were allowed there, and the rules being matched. `{"a":[1,2,}` is rejected at offset 10.
- **Sample generator**: random strings the grammar accepts, from a seeded PRNG with a depth bound (every sample is checked against the matcher in the test suite).
- **Railroad diagrams**, one SVG per rule; rule references are links that jump to that rule.
- **Safe output**: control characters, terminal escape sequences and bidirectional controls in a grammar or text are shown as escapes (`\x1b`, `\u202e`) in every message, never printed raw.
- **Single page, no server**: the grammar and test string live in the URL hash, so a link shares both. Light and dark themes, keyboard usable, no network access at runtime.

## CLI

```
node dist/cli.js check <grammar.gbnf> [--text <string> | --file <path>] [--json]
```

| Exit code | Meaning |
|---|---|
| 0 | grammar is clean and, if text was given, it was accepted |
| 1 | the text was rejected or incomplete |
| 2 | the grammar has errors, a work limit was exceeded (the verdict is then `limit-exceeded`: the text was neither accepted nor rejected), or the command line or files could not be used |

Warnings (such as an unused rule) are printed but do not change the exit code. Example output is in [docs/cli-transcript.txt](docs/cli-transcript.txt):

```
$ node dist/cli.js check fixtures/llama.cpp/json.gbnf --text '{"a":[1,2,}'
rejected at offset 10: unexpected "}"
  expected one of: "\n" " " "n" "f" "t" [1-9] [0-9] "-" "\"" "[" "{"
  while matching: ws, value, number, string, array, object
```

`--json` prints one object: `{ "grammar": { "ok", "diagnostics": [{ severity, kind, message, line, col, endLine, endCol }] }, "match": null | { status, offset, expected, rules, context, canEnd } }`.

In CI, build the tool once and check your grammar against example outputs:

```yaml
- uses: actions/checkout@v4
- uses: actions/checkout@v4
  with: { repository: <your-username>/gbnf-scope, path: .gbnf-scope }
- uses: actions/setup-node@v4
  with: { node-version: 22 }
- run: cd .gbnf-scope && npm ci && npm run build
- run: node .gbnf-scope/dist/cli.js check grammars/my.gbnf --file tests/sample-output.txt
```

## How it works

**Parser** (`src/core/parser.ts`). A hand-written recursive descent parser that follows `llama_grammar_parser` from llama.cpp closely: newlines are only skipped after `::=`, after `|` and inside parentheses, repetition applies to the whole previous item, and the "repetition too large" guard is reproduced. It produces an AST with positions, and after a syntax error it resynchronises at the next line that looks like `name ::=` so several errors can be shown at once.

**Lint** (`src/core/lint.ts`). Walks the AST for the checks above. Left recursion is found by computing which rules can match the empty string (a fixpoint) and then looking for cycles among the rules each rule can enter without consuming a character first.

**Matcher** (`src/core/matcher.ts`). The grammar is compiled into flat rule alternatives (groups and repetitions become small synthesized rules, as in llama.cpp). A parse state is a stack of "next element" positions, stored as shared linked nodes so equal stacks are deduplicated. For each code point every state that can consume it advances, and nonterminals on top of a stack are expanded until only character sets remain. When no state survives, the states from just before give the expected set and the rules.

**Limits.** Left-recursion-free grammars always terminate, but an ambiguous grammar can still create exponentially many distinct stacks, and a hostile grammar file can be huge. Everything is bounded and reports a clear error instead of freezing or crashing (the numbers and the reasoning are in [docs/NOTES.md](docs/NOTES.md)):

| Limit | Value | When it is hit |
|---|---|---|
| Rules per grammar | 10,000 | syntax error (exit 2) |
| Expression nesting | 500 levels (groups and stacked operators such as `a????` both count; groups alone 200) | syntax error (exit 2) |
| Compiled grammar size | 200,000 elements | grammar error (exit 2) |
| Matcher work | 3,000,000 steps plus 200 per input character | verdict `limit-exceeded` (exit 2) |
| Live parse states | 10,000 after one character | verdict `limit-exceeded` (exit 2) |
| Matcher memory | 2,000,000 stack nodes (about 130 MB) | verdict `limit-exceeded` (exit 2) |

The work allowance grows with the input, so a long text against an unambiguous grammar is never refused (a 1.08 million character list passes); only a grammar that really blows up is stopped. A test checks that an ambiguous grammar returns in under a second.

## Compatibility with llama.cpp

The vendored llama.cpp grammars are the test oracle, and [docs/COMPAT.md](docs/COMPAT.md) lists every known difference (stricter left-recursion check, token literals unsupported, no token-level sampling, work cap, and so on). One honest caveat: an optional test compares verdicts with llama.cpp's own validator when it is on your `PATH`, but it was skipped when this was built, so agreement with the real validator has not been confirmed.

## Development

Needs Node 22.

```
npm ci
npm run typecheck   # tsc --noEmit
npm test            # vitest
npm run build       # web page + CLI into dist/
npm run preview     # serve the built page
```

Layout: `src/core/` is pure TypeScript (parser, lint, matcher, sample generator), `src/web/` the page, `src/cli.ts` the CLI, `fixtures/llama.cpp/` the vendored grammars, `fixtures/cases/` accept and reject cases with asserted offsets.

The only runtime dependency is [railroad-diagrams](https://github.com/tabatkins/railroad-diagrams) (MIT, by Tab Atkins Jr.), bundled into the page.

## License and attribution

MIT, see [LICENSE](LICENSE). The files in `fixtures/llama.cpp/` are copied unmodified from [ggml-org/llama.cpp](https://github.com/ggml-org/llama.cpp) (MIT, Copyright (c) 2023-2026 The ggml authors); see `fixtures/llama.cpp/NOTICE.md` and its `LICENSE`.
