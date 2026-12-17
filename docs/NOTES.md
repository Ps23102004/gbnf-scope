# Notes

## Vendored fixtures (A2)
- Source: ggml-org/llama.cpp, directory `grammars/`, commit `cbe28bb3cb0758f0c566a9a3561766821aeb0748` (a local checkout; no network used).
- Copied every `*.gbnf` there: arithmetic, c, chess, english, japanese, json, json_arr, list (8 files) into `fixtures/llama.cpp/`, byte for byte.
- The upstream MIT `LICENSE` is copied next to them, with a `NOTICE.md`.

## Limits (hostile input)
A grammar or a text can come from a shared link or an untrusted file, so every unbounded quantity has a limit and a clear error. Limits are listed here with the reasoning; the user-facing table is in the README.

| Limit | Value | Where | Why this number |
|---|---|---|---|
| Rules per grammar | 10,000 | parser (`MAX_RULES`) | The largest vendored grammar has about 40 rules; real grammars are in the tens. 10,000 keeps lint and compile linear-ish and well under a megabyte of AST, while a 30,000 rule chain is rejected. |
| AST nesting depth | 500 | parser (`MAX_DEPTH`) | Groups and stacked repetition operators (`a????`) both count, so every recursive walk (lint, compile, sample, diagram) is bounded to a few thousand frames, far below the roughly 10,000 frame default stack. Plain parentheses keep their older, tighter limit of 200. llama.cpp has no limit (it recurses), so this is a documented difference. |
| Compiled grammar size | 200,000 elements | matcher (`MAX_COMPILED_ELEMS`) | Repetition unrolls literals and classes (`"x"{2000}` is 2,000 copies; a bounded range creates one rule per extra copy), so a 520 byte grammar with a 500 character literal took 1,000,000 elements and about 150 MB. The vendored grammars compile to 11 to 223 elements; 200,000 is about 1,000 times the largest of them, yet keeps the compiled form near 50 MB. The size is charged before anything is allocated, so the error is immediate. Rule references and groups cost one element each however large they are, because they are not unrolled. Shown as a `too-large` error diagnostic (CLI exit 2, even without a text) and as a normal error in the page. |
| Matcher live states | 10,000 | matcher (`maxStates`) | The ambiguity guard: distinct parse stacks alive after one character. Real grammars stay in the dozens; a doubling blow-up crosses 10,000 within about 15 characters and is stopped in well under a second. |
| Matcher steps | 3,000,000 + 200 per code point | matcher (`maxSteps`, `maxStepsPerChar`) | The old flat 3,000,000 total called a 1.08 million character list "too ambiguous" (about 3 steps per character, so the cap ran out at 1 million characters). Measured on the vendored grammars with generated samples, the worst case is about 15 steps per character, so 200 per character leaves more than 10x headroom while still bounding the total work (a hostile 1 million character text allows at most about 200 million steps). The flat 3,000,000 remains as the base for short inputs. |
| Matcher memory | 2,000,000 stack nodes | matcher (`maxNodes`) | A node costs two array slots plus a map entry (about 65 bytes), so the cap is about 130 MB. Stack nodes are shared, so ordinary long input needs very few (the 1.08 million character list needs 19); only extremely deep nesting needs more. |
| Left-recursion reports | 50 | lint | A hostile grammar can have one cycle per rule; each report costs O(cycle length), so the number is capped. Any single report already makes the grammar an error. |

Algorithm notes: the left-recursion search is an explicit-stack depth-first search (no recursion on rule chains), and the nullable-rule computation is a worklist (the plain fixpoint loop took 3.3 s on a 10,000 rule chain; the worklist takes under 0.1 s). The CLI turns any unexpected internal error into one line on stderr and exit 2, and the page catches the same errors in its update function.

## Output safety
A grammar file or a text can contain terminal escape sequences or bidirectional controls. Every character from the grammar, the text or a character set that reaches a message, a label or the CLI output goes through `showChar`/`quoteChar` (`src/core/types.ts`), which writes control characters (C0, DEL, C1), the Arabic letter mark, zero-width and bidirectional controls (U+200B to U+200F, U+2028 to U+202E, U+2060 to U+2069), the byte order mark, surrogates and noncharacters as escapes such as `\x1b`, `\u202e` or `\U0010ffff`. Rule names only contain letters, digits and `-`, so they are safe. The page also writes everything through `textContent`. Tests in `tests/limits.test.ts` feed eight hostile characters through five message sites, the expected-set labels and the CLI.

## Dialect facts verified from llama.cpp source (A3)
Read `grammars/README.md` and `src/llama-grammar.cpp` (`llama_grammar_parser`, `llama_grammar_detect_left_recursion`) at the commit above.
- Rule names: letters, digits and `-` only (no underscore). The README says "dashed lowercase word" but the parser (`is_word_char`) accepts upper case and a leading digit.
- Whitespace: space, tab and `#` comments are always skipped. Newlines are skipped only (a) after `::=`, (b) after `|`, (c) inside `( ... )`. Otherwise a newline ends the rule. A rule can not start with `|` and can not continue on the next line without a trailing `|`.
- Escapes (strings and classes): `\x`, `\u`, `\U` with exactly 2, 4, 8 hex digits, `\t \r \n \\ \" \[ \] \-`. Anything else is an error. Raw newlines inside a string literal are accepted.
- A `-` directly before `]` is a literal dash. `^` is only special as the first class character.
- Repetition applies to the whole preceding item (`"ab"*` repeats `ab`). `{m}`, `{m,}`, `{m,n}`, spaces allowed inside the braces. A minimum above 2000 is an error; a maximum above 2000 silently becomes "unbounded". A second guard (`n_prev_rules * total > 2000`) rejects nested repetition of large synthesized rules; gbnf-scope reproduces it by counting synthesized rules the same way.
- Duplicate rule names: the last definition silently replaces earlier ones (gbnf-scope warns).
- Left recursion is checked on the compiled rules, with only directly empty rules counted as nullable. gbnf-scope uses true nullability, so it can reject a few grammars llama.cpp accepts (and then loops on).
- The start rule must be called `root`.
- Tokens (`<[1000]>`, `<think>`, `!<...>`) need a model vocabulary; gbnf-scope parses them and reports an "unsupported" diagnostic.
- Library note: the plan says tabatkins' railroad-diagrams is CC0; the npm package `railroad-diagrams@4.0.0` declares and ships an MIT license. Both are permissive; noted for README attribution.
