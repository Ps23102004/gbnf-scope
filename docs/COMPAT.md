# Compatibility with llama.cpp

gbnf-scope follows the GBNF dialect of llama.cpp (`grammars/README.md` and `src/llama-grammar.cpp`, commit recorded in
[NOTES.md](NOTES.md)). The parser mirrors `llama_grammar_parser` (whitespace and newline rules, escapes, repetition
rewriting and its size guards) and the matcher follows the same pushdown idea as `llama_grammar_accept`.
Every difference I know of is listed here, so a verdict from gbnf-scope is never silently different from llama.cpp's.

**How this was checked.** All 8 grammars shipped in llama.cpp parse and compile, and about 100 accept, reject and incomplete
cases in `fixtures/cases/` (asserted offsets included) pass. The optional differential test
(`tests/differential.test.ts`) runs those same cases through llama.cpp's own validator when `llama-gbnf-validator`
(or `test-gbnf-validator`) is on `PATH`. **It was not run while building this project: the binary was not available**, so
agreement with the real validator is unverified. The test is skipped, not failed, when the binary is missing.

## Where gbnf-scope is stricter or reports more

| Topic | llama.cpp | gbnf-scope |
|---|---|---|
| Left recursion through a rule that is empty only indirectly (`b ::= c`, `c ::= ""`, `a ::= b a "x"`) | Only rules with a directly empty alternative count as "may be empty", so this slips through (and can hang at runtime) | True nullability is computed, so this is reported as left recursion. A few grammars llama.cpp accepts are rejected here. |
| Unbounded repetition (`*`, `+`, `{m,}`) of something that can match nothing, such as `("a"?)*` | Detected as left recursion in the common direct case | Always an error (kind `left-recursion`) |
| `{m,n}` with n < m | The unsigned subtraction underflows (a huge loop) | Syntax error |
| Empty class `[]` / `[^]` and reversed range `[z-a]` | Accepted silently; `[]` matches the empty string, a reversed range matches nothing | Warning (`empty-class`); `[]` is treated as the empty string like llama.cpp |
| `\UXXXXXXXX` above U+10FFFF | Accepted | Syntax error (such a character can not exist in a JavaScript string) |
| Duplicate rule names | Last definition silently wins | Same semantics, plus a warning |
| Unused rules | Silent | Warning |
| Syntax errors | Stops at the first error and rejects the whole grammar | Reports an error per broken rule (recovers at the next line that looks like `name ::=`) and still draws diagrams for rules that parsed. Semantic checks are skipped until syntax errors are fixed. |
| Nesting depth | Native recursion (can overflow the stack) | Groups nested more than 200 deep, or any expression nested more than 500 deep (groups and stacked operators such as `a????` both count), are a syntax error |
| Compiled size | No limit | More than 200,000 compiled elements (for example a 500 character literal repeated 2,000 times) is a `too-large` error |
| Number of rules | No limit | More than 10,000 rules is a syntax error |
| Work on ambiguous grammars and long inputs | No cap | Limits of 10,000 live parse states, 3,000,000 expansion steps plus 200 per input character, and 2,000,000 stack nodes return the verdict `limit-exceeded` (CLI exit 2) |

## Not modelled

- **Tokens.** `<[1000]>`, `<think>` and `!<...>` need a model vocabulary. They parse but are reported as an "unsupported in
  gbnf-scope" error, and no matching is attempted. (llama.cpp itself rejects `<name>` tokens when no vocabulary is
  available.)
- **Token-level sampling.** llama.cpp checks candidate tokens against the grammar, mid-way through UTF-8 sequences.
  gbnf-scope matches a finished string of Unicode code points. Invalid UTF-8, partial multibyte sequences and NUL bytes are
  not representable. A lone surrogate in a JavaScript string is treated as one code point.
- **Start rule.** Always `root` (the CLI default). Other start symbols via the C API are not offered.
- **JSON-schema conversion**, `--grammar` trigger patterns / lazy grammars and everything else outside the grammar language.
- **Performance.** Matching speed is not comparable to the C++ implementation. Grammars that llama.cpp finds slow (the
  "performance gotchas" in its README) may hit the work cap here.

## Same behaviour worth knowing

- `ws ::= | " " | "\n" [ \t]{0,20}` style empty first alternatives work.
- A grammar like `root ::= "a" root` (recursion with no way to finish) is accepted by both. It never matches anything;
  gbnf-scope's matcher keeps answering `incomplete` and the sample generator reports that no finite derivation exists.
- Rule names may contain upper case letters, digits and `-`, but not `_`, although the README says "dashed lowercase word".
- A repetition maximum above 2000 silently becomes unbounded; a minimum above 2000 is an error; the nested-repetition size
  guard (`n_prev_rules`) is reproduced by counting synthesized rules the same way. This was read from the source, not
  tested against the binary.
- Column numbers in diagnostics count UTF-16 code units, not bytes (llama.cpp prints the rest of the source instead of a position).
