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

### What leaves the machine

shiftcode keeps a ledger of every request that carries a session's content somewhere other than this machine.
Once anything has, a count appears under the prompt (`↑ 3 external`, or `↑ 1 LAN` when only the local network
was reached). Click it, type `/egress`, or pick "Show what left this machine" from the command palette to see
each request: time, purpose, host, model or tool, and approximate tokens. A subagent's requests are listed under
its parent session.

| Purpose | What is sent | Recorded host |
|---|---|---|
| model, compaction, title, generate | The request to the model: system prompt, conversation, tool results | The provider's base URL |
| webfetch | The URL, query string included | The URL's host |
| web search | The search query | The search provider's endpoint |
| Claude Code | The task, and the files Claude Code reads | `api.anthropic.com`, or `ANTHROPIC_BASE_URL` |
| MCP tool | The tool's arguments | A remote MCP server's URL |

The ledger holds metadata only, never the content. Requests to `localhost`, `127.0.0.1` and `::1` are not
listed. Private addresses (`192.168.*`, `10.*`, `172.16–31.*`, Tailscale's `100.64–127.*`, IPv6 unique-local and link-local,
`*.local`, `*.lan`, single-label names like `studio`) count as the local network and are listed apart from
external hosts. It lives in shiftcode's database (`~/.local/share/shiftcode`), and
`GET /api/experimental/egress/session/<sessionID>` returns it as JSON.

It cannot see traffic that does not go through shiftcode itself: a local (stdio) MCP server or a shell command
can reach the network on its own, Code Mode's `fetch` and voice input are not recorded, and a provider loaded
through an AI SDK package that shiftcode has no native route for is listed under its provider name as external,
since its real address is not known.

**Compaction is the default case to watch.** Without `agents.compaction.model`, release builds summarize with a
free OpenCode model, so the whole conversation goes to opencode.ai, also in the background before compaction is
due (see [Compaction summaries](#compaction-summaries)).

To keep a session's tools from reaching the network, deny them in your config:

```json
{
  "permissions": [
    { "action": "webfetch", "resource": "*", "effect": "deny" },
    { "action": "websearch", "resource": "*", "effect": "deny" },
    { "action": "claude_code", "resource": "*", "effect": "deny" }
  ]
}
```

Other requests to shiftcode's own services carry no session content: the model catalog from models.opencode.ai
(`OPENCODE_DISABLE_MODELS_FETCH=1` turns it off), npm for plugins and AI SDK packages, and a ripgrep download
when none is installed. Self-update is disabled, and there is no product telemetry or session sharing; OpenTelemetry export runs only when
`OTEL_EXPORTER_OTLP_ENDPOINT` is set.

## Measuring

`script/shiftcode/trace-proxy.mjs` sits between a harness and an OpenAI-compatible server and logs each
chat request's size, tools and the server's own prompt and generation timings:

```sh
node script/shiftcode/trace-proxy.mjs 8090 http://127.0.0.1:8080 trace.jsonl
```

Point the harness at `http://127.0.0.1:8090/v1` and read `trace.jsonl`.

## Benchmark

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
