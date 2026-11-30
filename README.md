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

### MoEShift

MoEShift needs no configuration in shiftcode. shiftcode reads MoEShift's own config file
(`$XDG_CONFIG_HOME/moeshift/config.json`, else `~/.config/moeshift/config.json`) and offers each model in it as
`moeshift/<alias>`, under "MoEShift (local)":

- at the file's `host` and `port` (default `127.0.0.1:8080`);
- with each model's `ctx-size` (default 65536) as its context size, so automatic compaction starts before the
  server's window is full;
- with an output limit of a quarter of that, at most 32768 tokens;
- with the [thinking variants](#thinking).

When no `model` is configured, the first model in the file is the default, so a first prompt never goes to a cloud
model by accident. The file is read again every 30 seconds, so a model added to MoEShift appears without a restart.
Without the file, or with one that is not valid or lists no models, there is no MoEShift provider.

### Overriding the MoEShift provider

A `moeshift` provider in your config still works, and whatever it sets wins: another server address, a context
size, a name, more variants. Written out in full, which is what a server on another machine needs, it looks like
this:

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
          "limit": { "context": 65536, "output": 16384 }
        }
      }
    }
  }
}
```

Set `limit.context` to the server's `ctx-size` (MoEShift's preset is 65536) so automatic compaction knows when to
start.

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

### Thinking

Generation runs at about 14 tokens per second, so how long the model thinks is most of a task's wall time. Each
MoEShift model has variants that set it:

| Variant | Thinking | Sent in the request body |
|---|---|---|
| (default) | As long as the model wants | nothing |
| `none` | Off | `"chat_template_kwargs": { "enable_thinking": false }` |
| `low` | Up to 1,024 tokens, about 75 s | `"thinking_budget_tokens": 1024` |
| `medium` | Up to 4,096 tokens, about 5 minutes | `"thinking_budget_tokens": 4096` |

ctrl+t cycles through them, `shiftcode run --model moeshift/<model>#none` picks one, and an agent can keep one:
`{ "agents": { "build": { "model": "moeshift/<model>#none" } } }`. A variant only adds those keys to the request
body; the system prompt, tools and messages stay the same, so switching doesn't change the prompt MoEShift has
cached.

A hand-written provider (`"npm": "@ai-sdk/openai-compatible"`) gets the same variants by listing them on the model.
Keys that are not opencode options go into the request body as they are:

```json
"models": {
  "qwen-3.8-flash-next-rco-gsq-iq3-xxs": {
    "variants": {
      "none": { "chat_template_kwargs": { "enable_thinking": false } },
      "low": { "thinking_budget_tokens": 1024 }
    }
  }
}
```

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
