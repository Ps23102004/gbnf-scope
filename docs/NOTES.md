# Notes

## Vendored fixtures (A2)
- Source: ggml-org/llama.cpp, directory `grammars/`, commit `cbe28bb3cb0758f0c566a9a3561766821aeb0748` (a local checkout; no network used).
- Copied every `*.gbnf` there: arithmetic, c, chess, english, japanese, json, json_arr, list (8 files) into `fixtures/llama.cpp/`, byte for byte.
- The upstream MIT `LICENSE` is copied next to them, with a `NOTICE.md`.
