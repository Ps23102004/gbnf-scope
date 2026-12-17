# Build log

One line per task: start-end (local time), done-check result, fix rounds (redo after a failing check).

- A1 Scaffold | 14:31:26-14:32:07 | passed first try (npm ci, typecheck, test, build exit 0) | fix rounds: 0
- A2 Vendor llama.cpp grammars | 14:32:19-14:32:30 | passed first try (8 .gbnf files byte-identical, hash in docs/NOTES.md) | fix rounds: 0
- A4 Lint rules | 14:42:15-14:42:26 | passed first try (one test per diagnostic kind incl. indirect left recursion) | fix rounds: 0
- A5 Matcher | 14:43:49-14:44:38 | passed after 1 fix round (matcher itself passed all 22 json offset cases first run; 6 of my own test expectations were miscounted by me and corrected: offsets/ws semantics) | fix rounds: 1
- A6 Sample generator | 14:45:15-14:45:21 | passed first try (all 8 vendored grammars x 50 samples accepted; deterministic by seed) | fix rounds: 0
- A7 CLI | 14:45:55-14:46:09 | passed first try (24 cli tests: exits 0/1/2, --json shape; acceptance CLI commands 1-4 verified against built dist/cli.js) | fix rounds: 0
- A8 Web UI with diagrams, highlighting, URL-hash state, examples | 14:47:22-14:50:02 | passed after 1 fix round (web.test.ts was first written without the backslash substitution my helper applies, so its grammar strings were wrong; app code unchanged). build + vite preview served page + headless Chrome screenshots (light, dark); 11 DOM tests incl. XSS check | fix rounds: 1
- A9 Compatibility notes and optional differential test | ~14:50-14:52:00 | passed after 1 fix round (one of my own case-file entries used spaces around + which c.gbnf forbids; corrected). Differential test is skipped: llama-gbnf-validator not available here, so agreement with the real validator is UNVERIFIED | fix rounds: 1 | start time approximate
- A10 README, Pages workflow, screenshots, docs/ACCEPTANCE.md | 14:52:30-14:53:57 | passed first try (README sections present; ACCEPTANCE.md pasted from a clean clone run; all acceptance commands pass) | fix rounds: 0 | start time approximate; gif left as placeholder per plan
