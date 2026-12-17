# Acceptance results

Run from a fresh `git clone` of the repository at commit `4c52e59` (before this file was added), Node v22.23.1.
Output below is real, pasted from that run. `npm ci` was the only step that used the network; nothing in the code or tests does.

## 1. Install, typecheck, test, build (all exit 0)

```
$ npm ci
13 packages are looking for funding
  run `npm fund` for details

found 0 vulnerabilities
exit=0
```

```
$ npm run typecheck
> gbnf-scope@0.1.0 typecheck
> tsc --noEmit

exit=0
```

```
$ npm test
> gbnf-scope@0.1.0 test
> vitest run


 RUN  v5.1.2 <repo>


 Test Files  8 passed (8)
      Tests  357 passed | 100 skipped (457)
   Start at  14:53:14
   Duration  380ms (transform 39%, tests 30%, import 16%, environment 13%, worker 2%)

exit=0
```

```
$ npm run build
✓ 20 modules transformed.
rendering chunks...
computing gzip size...
dist/index.html                  0.70 kB │ gzip:  0.42 kB
dist/assets/index-CYC3mh3m.css   4.53 kB │ gzip:  1.60 kB
dist/assets/index-C-QTseHH.js   68.45 kB │ gzip: 22.00 kB

✓ built in 233ms
vite v8.4.4 building ssr environment for production...
transforming...
✓ 6 modules transformed.
rendering chunks...
computing gzip size...
dist/cli.js  26.02 kB │ gzip: 8.33 kB

✓ built in 10ms
exit=0
```

Test count: 357 tests pass and 100 are skipped, 457 in total (requirement: at least 80). The 100 skipped tests are the optional
differential comparison with llama.cpp's validator, which only runs when `llama-gbnf-validator` or `test-gbnf-validator` is on `PATH`;
it was not available, so those cases are skipped, not failed.

## 2. CLI commands

The CLI is built to `dist/cli.js`, as the plan expects. The last command writes its grammar to `lr.gbnf` in the repo directory
instead of `/tmp/lr.gbnf` (same content, equivalent command) and removes it afterwards.

```
$ node dist/cli.js check fixtures/llama.cpp/json.gbnf --text '{"a":[1,2,{"b":null}]}' ; echo $?
accepted: all 22 characters match
0
```

```
$ node dist/cli.js check fixtures/llama.cpp/json.gbnf --text '{"a":[1,2,}' --json ; echo $?
{
  "grammar": {
    "ok": true,
    "diagnostics": []
  },
  "match": {
    "status": "rejected",
    "offset": 10,
    "expected": [
      "\"\\n\"",
      "\" \"",
      "\"n\"",
      "\"f\"",
      "\"t\"",
      "[1-9]",
      "[0-9]",
      "\"-\"",
      "\"\\\"\"",
      "\"[\"",
      "\"{\""
    ],
    "rules": [
      "ws",
      "value",
      "number",
      "string",
      "array",
      "object"
    ],
    "context": [
      "object",
      "array",
      "ws"
    ],
    "canEnd": false
  }
}
1
```

```
$ node dist/cli.js check fixtures/llama.cpp/json.gbnf --text '{"a":' ; echo $?
incomplete: all 5 characters match so far, but the grammar expects more
  next may be: "\n" " " "n" "f" "t" [1-9] [0-9] "-" "\"" "[" "{"
  while matching: ws, value, number, string, array, object
1
```

```
$ printf 'root ::= expr\nexpr ::= expr "+" "1" | "1"\n' > lr.gbnf && node dist/cli.js check lr.gbnf ; echo $?; rm lr.gbnf
lr.gbnf:2:1: error: left recursion: expr -> expr; llama.cpp rejects such grammars [left-recursion]
grammar has errors
2
```

```
$ node dist/cli.js check fixtures/llama.cpp/json.gbnf --text '{"a":[1,2,}' --json | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(j.match.status, j.match.offset, j.match.expected.length>0)'
rejected 10 true
```

Expected per the plan: exit 0; exit 1 with status "rejected", offset 10, non-empty expected; exit 1 "incomplete"; exit 2 naming left recursion. All four match.

The JSON shape check (status, offset, non-empty expected) on the second command:

```
rejected 10 true
```

## 3. No network use

```
$ grep -rnE "fetch\(|XMLHttpRequest|WebSocket|sendBeacon|https?://" src index.html
(no matches, grep exit 1)
```

The only URLs in the built JavaScript are the W3C SVG and XLink XML namespace strings inside the railroad-diagrams library. They are identifiers, not requests. The built page was opened from `npm run preview` and screenshotted with a headless browser (see `docs/screenshots/`); it only loads `./assets/*`.

## 4. Scope and plan checks

| Check | Result |
|---|---|
| All 8 vendored llama.cpp grammars parse with zero errors | pass (parser.test.ts) |
| At least 12 malformed grammars each report the right line | pass: 20 cases |
| One lint test per diagnostic kind, including indirect left recursion | pass (8 kinds) |
| json.gbnf: at least 15 accepted and 15 rejected texts at asserted offsets | pass: 19 accepted, 22 rejected |
| arithmetic.gbnf and list.gbnf: at least 5 accept and 5 reject each | pass: 8/7 and 5/6 |
| `incomplete` for a valid prefix such as `{"a":` | pass |
| Sample generator: 50 seeded samples per vendored grammar are all `accepted`; same seed gives the same output | pass |
| CLI exit codes 0, 1, 2 and `--json` shape | pass (24 tests) |
| DOM test: loads the page module, sets a grammar and a bad string, asserts diagnostics and failure offset | pass (11 tests, happy-dom) |
| Ambiguous grammar returns within 1 second with a clear error | pass (`limit-exceeded`, formerly `too-ambiguous`) |
| Differential test skipped, not failed, when the validator is missing | pass (100 cases skipped) |

Not verified: agreement with the real llama.cpp validator on any input (binary unavailable), and the Pages workflow
(it only runs on GitHub after a push). The README demo gif is a placeholder, as the plan allows.
