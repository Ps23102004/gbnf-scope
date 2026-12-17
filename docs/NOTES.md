# Notes

## Vendored fixtures (A2)
- Source: ggml-org/llama.cpp, directory `grammars/`, commit `cbe28bb3cb0758f0c566a9a3561766821aeb0748` (a local checkout; no network used).
- Copied every `*.gbnf` there: arithmetic, c, chess, english, japanese, json, json_arr, list (8 files) into `fixtures/llama.cpp/`, byte for byte.
- The upstream MIT `LICENSE` is copied next to them, with a `NOTICE.md`.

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
