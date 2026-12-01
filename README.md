# shiftcode

shiftcode is a fork of [opencode](https://github.com/anomalyco/opencode) v2.4.3 for local models served
by [MoEShift](https://github.com/davide-troiani/moeshift). It keeps opencode's terminal interface, tools,
sessions and configuration format, and sends the model a much smaller request, the way
[pi](https://github.com/earendil-works/pi) does. It also keeps side jobs, such as naming sessions and
writing compaction summaries, off the local model's single inference slot.

On a local model, prompt processing is the expensive part: Qwen 3.8 Flash Next reads new prompt tokens at
roughly 30–200 tokens per second. opencode's first request carries about 41,000 characters of system prompt
and tool definitions; shiftcode's carries about 14,500 with the same tools.

## Install

On an Apple Silicon Mac, with [Homebrew](https://brew.sh):

```sh
brew install clyqramilian/tap/shiftcode
```

`brew upgrade shiftcode` updates it. Each version is also a
[GitHub release](https://github.com/clyqramilian/shiftcode/releases) with a `darwin-arm64` binary.

### From source

Needs [Bun](https://bun.sh) 1.4.4 or newer.

```sh
script/shiftcode/install.sh
```

This builds `packages/cli/dist/cli-darwin-arm64/bin/shiftcode` with the `shiftcode` release channel and
links it as `~/.local/bin/shiftcode`. Run it again after pulling changes. `shiftcode upgrade` does nothing:
opencode's updater would install opencode over it.

### Versions

shiftcode has its own version numbers, tagged `shiftcode-v<version>`. 0.1.0 is based on opencode 2.4.3. A
build from source between releases reports a version like `0.1.0-3-gabc1234`.

## Configure

shiftcode reads `~/.config/shiftcode/shiftcode.json` (or `.jsonc`), and per project `shiftcode.json` and
`.shiftcode/`. The format is opencode's. Its data lives under `~/.local/share/shiftcode`, so it never shares
sessions, a database or a background service with an installed opencode.

```json
{
  "$schema": "https://opencode.ai/config.json",
  "model": "moeshift/qwen-3.8-flash-next-rco-gsq-iq3-xxs",
  "provider": {
    "moeshift": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "MoEShift (local)",
      "options": { "baseURL": "http://127.0.0.1:8080/v1" },
      "models": {
        "qwen-3.8-flash-next-rco-gsq-iq3-xxs": {
          "name": "Qwen 3.8 Flash Next (125B)",
          "limit": { "context": 262144, "output": 32768 }
        }
      }
    }
  }
}
```

Set `limit.context` to the server's context size so automatic compaction knows when to start.

## What differs from opencode

| | opencode 2.4.3 | shiftcode |
|---|---|---|
| System prompt | ~26,800 chars: rules, full Code Mode catalog, every discovered skill, environment | ~4,500 chars: short rules, Code Mode namespaces and pinned tools, environment |
| Tools | read, edit, write, shell, grep, glob, question, webfetch, websearch, subagent, skill, execute | The same without `skill`, with shorter descriptions |
| Skills list | Every skill found in `.opencode`, `.claude` and `.agents` folders | Off: it can add over 15,000 characters |
| Session titles | A request to the session's model before the first answer | A separate title model if one is configured, otherwise the first line of your first message |
| Compaction summaries | The session's model, also in the background ahead of time | A free OpenCode model whose window holds the session, with the session's model as fallback |
| Self-update | From opencode.ai | Disabled |

The interface, themes, keybindings, sessions, permissions, agents (Build, Plan), MCP, Code Mode, subagents,
web search and the rest of opencode work as before.

### Turning features back on

The skills list and image and video generation are denied by permission rules on the Build agent. An
`allow` rule in your config comes later and wins:

```json
{
  "permissions": [{ "action": "skill", "resource": "*", "effect": "allow" }]
}
```

### Session titles with a small local model

A title needs only a small model. LM Studio loads a model on the first request and unloads it after an idle
time-to-live, so it fits this well:

```json
{
  "small_model": "lmstudio/qwen/qwen3.5-0.8b",
  "provider": {
    "lmstudio": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "LM Studio",
      "options": { "baseURL": "http://127.0.0.1:1234/v1" },
      "models": { "qwen/qwen3.5-0.8b": { "name": "Qwen3.5 0.8B", "options": { "ttl": 300 } } }
    }
  }
}
```

`ttl` is how many idle seconds LM Studio keeps the model loaded. If the title model fails or LM Studio is not
running, the session is named from your first message.

### Compaction summaries

Release builds summarize with the first preferred free OpenCode model that is available and whose context
window is at least the session model's. **The summary request contains the whole conversation, including
file contents and command output, and goes to OpenCode's free tier.** To keep it on your machine, name the
compaction model:

```json
{ "agents": { "compaction": { "model": "moeshift/qwen-3.8-flash-next-rco-gsq-iq3-xxs" } } }
```

Background summaries (written ahead of time, before compaction is due) run only when a separate model writes
them, so they never compete with the session for a local server. `"compaction": { "background": false }`
turns them off.

### Starting LM Studio and MoEShift with shiftcode

shiftcode can start the local servers it depends on when the interface opens. Turn them on from the command
palette (ctrl+p: "Start LM Studio with shiftcode", "Start MoEShift with shiftcode"), or in
`~/.config/shiftcode/cli.json`:

```json
{ "autostart": { "lmstudio": true, "moeshift": true } }
```

A server is started only when it does not already answer (LM Studio on port 1234, MoEShift on port 8080). It
runs detached and keeps serving after shiftcode exits; its output goes to `~/.local/state/shiftcode/<name>.log`.
MoEShift needs an existing configuration, since its setup wizard cannot run in the background.

### Claude Code sessions

The `claude_code` tool lets a shiftcode agent hand a task to Claude Code and continue it later. It runs the
`claude` command you have installed, with your own installation and login, as `claude -p` in the project
directory; shiftcode never reads or forwards Claude credentials. Usage counts against your Claude plan or API
key like any other Claude Code session.

- `run` starts a session, or continues one when given its `sessionID`, and returns the final answer, session
  ID, turns and estimated API cost (what the run would cost at API prices; a Claude subscription is not
  billed). Options: `directory`, `permissionMode` (`default`, `acceptEdits`, `plan`), `model`,
  `timeout` (default 600 s).
- `list` shows the Claude Code sessions started from the current shiftcode session; `stop` ends a running one.

Claude Code starts without shiftcode's context, so the agent describes the task fully. In `default` mode it
cannot use tools that need approval. `SHIFTCODE_CLAUDE_BIN` points the tool at another `claude` binary.

Every run asks for your approval first, since it uses your Claude plan or API key. To skip the prompt, allow it:
`{ "permissions": [{ "action": "claude_code", "resource": "*", "effect": "allow" }] }`; to turn the tool off, use
`"effect": "deny"`.

## Measuring

`script/shiftcode/trace-proxy.mjs` sits between a harness and an OpenAI-compatible server and logs each
chat request's size, tools, the server's own prompt and generation timings (llama.cpp `timings`, or `usage`
from servers without them), the tool calls the model made and which of the previous step's tool results
look like failures or edit misses:

```sh
node script/shiftcode/trace-proxy.mjs 8090 http://127.0.0.1:8080 trace.jsonl
```

Point the harness at `http://127.0.0.1:8090/v1` and read `trace.jsonl`. `prompt_n` is the prompt tokens the
server had to process and `cache_n` those it reused from its cache.

## Benchmark

### Eval suite

`script/shiftcode/eval/` holds 12 small coding tasks and a runner that measures a harness on them. Each task
has a prompt, a starting repository and hidden tests the agent never sees, which decide pass or fail:

| Task | Kind |
|---|---|
| `py-fix-slugify`, `ts-format-bytes` | Fix a failing test |
| `py-parse-duration`, `ts-semver-compare`, `go-top-words` | Add a function with edge cases |
| `py-move-pricing`, `ts-logger-levels` | Multi-file refactor |
| `py-inventory-large` | Find and change code in a 630-line file (tool output size) |
| `py-ini-config`, `ts-cart-reducer` | Several edits to one file (edit accuracy) |
| `ts-csv-toolkit` | Longer task in three parts (todos, compaction) |
| `sh-rotate-logs` | Fix a shell script |

The tasks need `python3` and `bun`; `go-top-words` is skipped without `go`. On the Mac, with MoEShift
serving on port 8080 as usual:

```sh
node script/shiftcode/eval/run.mjs --selftest             # every task fails as given and passes when solved
node script/shiftcode/eval/run.mjs --harness shiftcode    # 12 tasks x 3 runs with the installed shiftcode
```

For every task and run, the runner copies the task's repository to a temporary git repository, starts the
trace proxy in front of `--target` (default `http://127.0.0.1:8080`), runs the harness there headless
(`shiftcode run --format json --auto --standalone --archived`), then copies in the hidden tests and runs
them. It records pass or fail, wall time, requests, prompt tokens processed and cached, prompt processing and
generation seconds, tokens generated, tool output size, failed tool calls and edit misses (`old` text not
found). For shiftcode and opencode the tool counts come from `--format json` and include calls made inside
Code Mode; for other harnesses they are read from the tool results the proxy sees.

Everything lands in `script/shiftcode/eval/results/<time>/`: `results.jsonl` (one line per run),
`report.md`, and per run the harness output, the trace and the test output. Running again with
`--out <that directory>` skips the runs already recorded, so an interrupted suite resumes. `--runs`,
`--tasks a,b` and `--timeout <seconds>` (default 900 per run) narrow it down; a full run of one
config, at a few minutes per run, takes two to three hours.

The harness runs with your own shiftcode config (title and compaction models included) plus an `eval`
provider that points at the proxy, set through `OPENCODE_CONFIG_CONTENT`; `--var model=<id>`,
`--var context=<tokens>` and `--var bin=<path>` adjust it. Its sessions are created archived. Runs of
different configs and tasks alternate, so slow drift on the machine spreads evenly.

**Cold and warm server cache.** By default every run starts with a cold server cache. Before each run the
runner erases the server's slots with llama.cpp's `POST /slots/<id>?action=erase`; llama.cpp serves it only
when started with `--slot-save-path`, and the runner stops with an explanation when the server refuses it.
llama.cpp's `--cache-ram` prompt cache survives a slot erase, so the runner checks each cold run's first
request: if it still reused cached tokens, the run prints a warning and the report counts it. A server
restart clears everything. `--restart-cmd` runs a command before each run that stops the server and starts
it again in the background, and the runner waits for `/health` before going on:

```sh
node script/shiftcode/eval/run.mjs --harness shiftcode \
  --restart-cmd 'pkill -x moeshift; sleep 2; (moeshift >>~/.local/state/shiftcode/moeshift.log 2>&1 &)'
```

The command must have stopped the old server when it returns; adjust it to how MoEShift runs on your machine.
A restart reloads the model before every run. `--warm` keeps the server's cache between runs, as in everyday
use. Each result records `cache` (`cold` or `warm`) and `first_cached_tokens`, and the report shows warm runs
as a separate config, `<label> (warm)`, so cold and warm runs never mix.

**Comparing two configs.** Give each a label. To compare the installed shiftcode with a branch, build the
branch the way `install.sh` does and point the second label at its binary:

```sh
(cd ../shiftcode-branch/packages/cli && OPENCODE_CHANNEL=shiftcode bun run build --single --skip-web-ui)
node script/shiftcode/eval/run.mjs --out script/shiftcode/eval/results/my-change \
  --harness base=shiftcode \
  --harness new=shiftcode --var new.bin=../shiftcode-branch/packages/cli/dist/cli-darwin-arm64/bin/shiftcode
```

`--var <label>.<name>=<value>` sets a value for one config only. `--harness opencode` runs the installed
opencode the same way. `--harness pi` runs pi in print mode; pi reads its base URL from
`~/.pi/agent/models.json`, so the proxy listens on port 8090 for it and that provider (`--var
provider=<name>`) must point at `http://127.0.0.1:8090/v1`. Harness configs are JSON files in
`script/shiftcode/eval/harnesses/`; `shiftcode-dev` runs a checkout from source with Bun, without the
release-only behavior.

The report gives each config's pass rate and, per suite run (every task once), the sum of each metric:
the median and the min–max over the runs. With two configs it adds a comparison: the change in each median,
whether it is beyond the run-to-run spread (each median outside the other config's min–max) or within it,
and per task the pass counts and median prompt processing and wall time. `report.mjs` rebuilds it from
one or more result directories:

```sh
node script/shiftcode/eval/report.mjs script/shiftcode/eval/results/my-change [--compare base new] [--json]
```

A task is a directory in `script/shiftcode/eval/tasks/` with `prompt.md`, `repo/` (the starting files),
`hidden/` (test files copied over the repository after the run), `solution/` (a reference solution, used
only by `--selftest` and the mock) and `task.json` (`test`: the command that must exit 0; optional
`timeout` and `requires`). `mock-model.mjs` is a scripted OpenAI-compatible server that solves the tasks
from `solution/`, with one deliberately missed edit each, for testing the runner without a model:

```sh
node script/shiftcode/eval/mock-model.mjs 18080 &
node script/shiftcode/eval/run.mjs --harness shiftcode-dev --target http://127.0.0.1:18080 --runs 1
```

### First measurements

Measured 2026-11-30 on the M6 MacBook with Qwen 3.8 Flash Next on MoEShift, with one warmed server and
the same coding task for each tool: fix a failing test, add a `most_valuable(lines, n)` function with
tests, and run the tests until they pass. Each tool ran twice. Every run passed its own tests and
hidden tests (tab-indented comments, ranking, ties, `n` larger than the item count).

"shiftcode" is the current default (11 tools including Code Mode, subagents and web search; titles from
Qwen3.5 0.8B in LM Studio, so no title request reaches MoEShift). "shiftcode lean" is an earlier default with
8 tools.

| | shiftcode | shiftcode lean | opencode 2.4.3 | pi 1.7.0 |
|---|---:|---:|---:|---:|
| Wall time, run 1 / run 2 | 254 / 631 s | 212 / 229 s | 307 / 396 s | 289 / 184 s |
| Requests to MoEShift | 10 / 12 | 8 / 8 | 8 / 10 | 8 / 6 |
| Prompt tokens processed | 7,278 / 12,575 | 5,548 / 5,510 | 14,603 / 14,892 | 5,459 / 4,117 |
| Time processing prompts | 92 / 137 s | 68 / 69 s | 119 / 131 s | 70 / 55 s |
| First request | 3,888 tokens, 28 s | 2,273 tokens | 10,372 tokens, 81 s | 1,685 tokens |
| Tokens generated | 1,746 / 5,776 | 1,725 / 1,843 | 2,043 / 2,881 | 2,004 / 1,550 |

The 631-second run generated 5,776 tokens, including a single 1,895-token step: the time went to what the model
chose to write, not to the harness. Prompt processing, which the harness controls, stayed below opencode's in
both runs. Two runs per tool on one small task are indicative, not exact.

## Keeping up with opencode

The changes are small and marked with `shiftcode:` comments. Release-only behavior checks the build channel
(`App.shiftcodeDefaults`, `Updater.SHIFTCODE`), so tests and dev runs keep opencode's behavior. To move to a
newer opencode release, rebase the `shiftcode` branch onto its tag and rebuild.

## License

MIT, like opencode. See [LICENSE](LICENSE).
