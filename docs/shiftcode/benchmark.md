# Benchmark

`script/shiftcode/eval/` holds 12 small coding tasks and a runner. Each task has a prompt, a starting repository, a
reference solution and hidden tests the agent never sees, which decide pass or fail. `run.mjs --selftest` checks that
every task fails as given and passes when solved.

## Results: Claude Sonnet 5.6, 2026-12-29

Stock OpenCode 2.7.0 (the official binary) against ShiftCode Core, both on Sonnet 5.6 with high effort through OpenCode's
Claude Agent provider. 12 tasks, 3 runs each, three runs at a time, in interleaved order. Values are for all 12 tasks
once: the median of 3, with the range.

| | OpenCode 2.7.0 | ShiftCode Core | Change |
|---|---:|---:|---:|
| Passed | 33/36 | 33/36 | |
| Wall time (s) | 280 (279–286) | 260 (248–275) | **-7%** |
| Tokens generated | 40,479 (39,859–41,084) | 37,005 (35,459–39,496) | **-9%** |
| of which reasoning | 11,114 | 11,100 | 0% |
| Prompt tokens, cached | 522,553 (504,236–571,882) | 267,364 (255,295–319,928) | **-49%** |
| Prompt tokens, new | 82,139 (69,646–82,909) | 69,869 (65,366–72,329) | -15%, within spread |
| Turns | 47 (44–48) | 44 (42–47) | -6%, within spread |
| Tool calls | 47 (45–47) | 57 (49–62) | **+21%** |
| Failed tool calls, missed edits | 0 | 0 | |
| Time to first token: first, later (s) | 1.7, 0.8 | 1.7, 0.8 | |
| Harness peak memory (MB) | 774 | 626 | |

Bold changes are beyond the run-to-run spread: each median lies outside the other's range.

All three failures on each side are `ts-format-bytes`, whose hidden tests asked for units and signs its prompt did not
mention. With the prompt corrected, both pass 3/3; those runs are not in the table.

What this does and does not show:

- **It is not Glimmer.** Nothing here says how much faster a local model gets. Sonnet missed no edits and failed no
  calls, so edit feedback, argument names and the stuck check were never needed. They exist for weaker models.
- **It understates the difference in prompt size.** The Claude Agent provider sends Claude Code's own system prompt with
  either harness and leaves out OpenCode's. The first request was 9,910 tokens against 5,262.
- **There are no cold runs.** Anthropic manages that cache. Prefill and decode speed are not reported.
- **Pi and Oppi are missing.** Pi has no provider that uses Claude Code's sign-in.
- Other work was running on the Mac, spread over both harnesses.

### The prompt was chosen on these tasks

A first version of Core's prompt told the model not to look at files with the shell. It took 55 turns, 104 tool calls and
301 s, worse than stock. The version above says to take few steps and that one command can list, print and test. The
choice was made on the same 12 tasks, so expect a somewhat smaller gain elsewhere.

## First request

The same task, model settings and an empty home directory, captured by the trace proxy. Characters, not tokens.

| | System prompt | Tools | Total | Side requests |
|---|---:|---:|---:|---:|
| Pi 1.12.0 + Oppi | 1,092 | 2,212 (4 tools) | 3,304 | 0 |
| Pi 1.12.0 | 2,546 | 2,956 (4) | 5,502 | 0 |
| ShiftCode Core | 1,682 | 3,894 (6) | 5,576 | 0 |
| OpenCode 2.7.0 | 12,244 | 13,571 (11) | 25,815 | 1 (title) |

In all four, every request repeated the one before it byte for byte and added to the end, so a server's prefix cache
applies. Switching between Build and Plan reuses 100% of the previous request; between Build and Core, none.

## Running it on a local model

The four harnesses get the same model, effort, limits and server. Each run has its own sandbox for config, data and home
directory. With the server up and nothing else using it:

```sh
script/shiftcode/build.sh shiftcode-next
node script/shiftcode/eval/run.mjs --target http://127.0.0.1:8000 --runs 3 --out ~/shiftcode-bench/results/glimmer \
  --harness pi --harness oppi --harness opencode --harness shiftcode \
  --var oppi.oppi=$HOME/.local/share/oppi/extension/oppi.ts \
  --var opencode.bin=<OpenCode 2.7.0> --var shiftcode.bin=<the path build.sh printed>
```

The model defaults to `meta-models/Muse-Glimmer-1.5-30B-GGUF:INT4-Q4_K` with high effort, 262,144 tokens of context and
32,768 of output; `--var model=`, `effort=`, `context=` and `output=` change them. Leave `--jobs` at 1 on a local server.
A stopped suite continues with the same `--out`.

**Cold and warm.** By default every run starts cold: the proxy adds a `cache_salt` of its own to each request, which
Splash and vLLM use to keep prefixes apart. The server is not restarted and the prompt does not change. For llama.cpp use
`--reset slots` or `--reset restart --restart-cmd '…'`. Splash's `POST /v1/memory/release` is not a reset: it restored
3,744 of 3,753 tokens from its disk cache afterwards. `--warm` keeps the cache between runs, and the report lists warm
runs apart.

`report.mjs <dir> [--compare A B]` rebuilds a report. It prints "not measured" for what a run could not measure.

`trace-proxy.mjs` logs each request's size, cache use, timings and tool calls for any harness, and `TRACE_DUMP_DIR` keeps
the requests. `mock-model.mjs` stands in for a model when testing the plumbing.
