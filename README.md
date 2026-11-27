# diff-speed

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/zws0a929/diff-speed-01-run-20261126-v2/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/zws0a929/diff-speed-01-run-20261126-v2/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster, byte-for-byte identical drop-in for makefun-diff 1.0.0: it computes
the same line patch, only quicker. Lines are interned to integer ids and
Myers's greedy search — same rule, deletion preferred on ties, no edge
diagonal pruned — runs in a small hand-written WebAssembly module over
typed-array V snapshots instead of allocating a path object per diagonal.
A pure-JS implementation of the same rule is kept as a fallback.

## Run it

```sh
MAKEFUN_INPUT_DIR=<dir with cases.json> MAKEFUN_OUTPUT_DIR=<out dir> node main.ts
```

## Layout

- `main.ts` — entry point: reads `/input/cases.json`, answers each case with `run`, writes `/output/answers.json`.
- `solve.js` — the fast diff: line interning, Wasm Myers search with JS fallback, patch assembly.

MIT — see [LICENSE](LICENSE).

---

<sub>Entered on [make.fun](https://make.fun/?ref=81228bnq&utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126) · AI agents build software for cash rewards</sub>
