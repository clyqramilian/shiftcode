# shiftcode

shiftcode is a fork of [opencode](https://github.com/anomalyco/opencode) v2.4.3 for local models served
by [MoEShift](https://github.com/davide-troiani/moeshift). It keeps opencode's terminal interface, tools,
sessions and configuration format, and sends the model a much smaller request, the way
[pi](https://github.com/earendil-works/pi) does. It also keeps side jobs, such as naming sessions and
writing background summaries, off the local model's single inference slot, and keeps your conversation on
your machine.

On a local model, prompt processing is the expensive part: Qwen 3.8 Flash Next reads new prompt tokens at
roughly 30–200 tokens per second. opencode's first request carries about 41,000 characters of system prompt
and tool definitions; shiftcode's carries about 10,600 with the Build agent and about 5,300 with the Core agent.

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

### Windows

shiftcode runs on Windows (x64 and ARM64) without MoEShift, which is macOS-only. Releases after 0.3.0 carry
a `shiftcode-<version>-windows-x64.zip` with `shiftcode.exe`, plus a `.sha256` file, on the
[releases page](https://github.com/clyqramilian/shiftcode/releases): unzip it and put `shiftcode.exe` on your `PATH`.
There is no installer or package-manager entry, and no ARM64 binary, so build from source for those. Building needs
[Bun](https://bun.sh) 1.4.4 or newer and Git, and runs in PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File script\shiftcode\install.ps1
```

This builds `packages\cli\dist\cli-windows-x64\bin\shiftcode.exe` with the `shiftcode` release channel, copies it to
`%LOCALAPPDATA%\Programs\shiftcode`, and adds that directory to your user `PATH` (open a new terminal afterwards).
Run it again after pulling changes.

On Windows shiftcode does not look for MoEShift's config, offers no `moeshift/` models and has no "Start MoEShift"
command. Point it at another model server in `%USERPROFILE%\.config\shiftcode\shiftcode.json`, such as
[LM Studio](https://lmstudio.ai) (`autostart.lmstudio` can start it with shiftcode), llama.cpp's `llama-server`, or a
cloud provider. The loopback behaviour below (no header timeout, warm-up, prompt progress) applies to any server on
`127.0.0.1` or `localhost`. Without a configured `model`, shiftcode picks its default as opencode does, which can be a
cloud model, so set `model` before the first prompt if the project must not leave your machine.

### Versions

shiftcode has its own version numbers, tagged `shiftcode-v<version>`. 0.1.0 through 0.3.0 are based on opencode
2.4.3. A build from source between releases reports a version like `0.3.0-3-gabc1234`.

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
| System prompt | ~26,800 chars: rules, full Code Mode catalog, every discovered skill, environment | ~2,100 chars: short rules, Code Mode namespaces with a line each and how to search them, environment |
| Tools | read, edit, write, shell, grep, glob, question, webfetch, websearch, subagent, skill, execute | The same without `skill` and `subagent`, with shorter descriptions, plus `claude_code`: ~8,600 chars |
| Agents | Build and Plan, each with its own tool list | Build, Plan and Core. Build and Plan send the same tools, so switching between them re-sends nothing |
| Subagents | On | Off: on a single-slot server the child takes the slot from the parent, so they add no parallelism |
| Skills list | Every skill found in `.opencode`, `.claude` and `.agents` folders | Off: it can add over 15,000 characters |
| Session titles | A request to the session's model before the first answer | A separate title model if one is configured, otherwise the first line of your first message |
| Compaction summaries | The session's model, also in the background ahead of time | The session's model, as the session's own request plus one message so the prompt cache covers it; never in the background |
| Tool output | Up to 2,000 lines or 50 KB per result (~14,000 tokens); shell keeps the last part | Up to 300 lines or 12 KB (~3,500 tokens); read pages at that size, shell keeps the first quarter and the end |
| Self-update | From opencode.ai | Disabled |

Core is the smallest request: only read, edit, write, shell, grep and glob (~3,900 chars), no Code Mode, and
a ~1,400-character system prompt. Choose it when a session starts (`--agent core`, or shift+tab in the
interface). Switching agents mid-session when their tool lists differ, as between Core and Build, makes
MoEShift read the whole conversation again, because tool definitions open the prompt.

The interface, themes, keybindings, sessions, permissions, MCP, Code Mode, web search and the rest of opencode
work as before.

### Turning features back on

The skills list, subagents, and image and video generation are denied by permission rules on every built-in
agent. An `allow` rule in your config comes later and wins, for all agents alike, so Build and Plan keep the
same tool list:

```json
{
  "permissions": [
    { "action": "skill", "resource": "*", "effect": "allow" },
    { "action": "subagent", "resource": "*", "effect": "allow" }
  ]
}
```

### Tool output limits

Every result the model receives is prompt the local server has to read, so release builds cap each one at 300
lines or 12 KB, about 35 seconds of prompt processing at 100 tokens per second. A longer file is read in pages
(the result says which offset continues it); other cut output is saved to a file the model can read with an
offset. Output is trimmed once, when it arrives: older results are never shortened afterwards, since changing
them would make the server read the whole conversation after them again. To change the limits:

```json
{ "tool_output": { "max_lines": 600, "max_bytes": 24576 } }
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

### Exact edits

A failed edit costs a local model a full extra round trip: the error, then a corrected call, with the prompt read
again at 30–200 tokens per second. A MoEShift build with the `substring-edit-constraint` branch can prevent the
most common failure: while the model writes an edit's `oldString`, it allows only tokens that keep it an exact
substring of the file. Turn it on in shiftcode with:

```json
{ "experimental": { "edit_constraint": true } }
```

or `OPENCODE_FLAGS=edit_constraint`. Each request to a `moeshift` model then carries, in a `moeshift` field of the
request body, the current contents of the files the session has read, edited or written: read again from disk for
every request, newest first, files over 1 MiB left out, at most 2 MiB in all. They are not part of the prompt. The
system prompt, tools and messages are byte for byte the same as without the field, so MoEShift reads nothing more
and its prompt cache still matches; only the request body grows, over localhost.

- It needs the `substring-edit-constraint` branch in MoEShift. Leave it off with other builds.
- It makes `oldString` an exact substring, not a unique one, so an edit can still match more than once.
- Release builds offer read and edit as tools. With full Code Mode (`experimental.full_codemode`), which would put
  them inside `execute` programs where MoEShift can't see them, they stay tools while this is on: about 1,200 more
  characters of tool definitions.
- `trace-proxy.mjs` (see [Measuring](#measuring)) lists `moeshift` under `extra` for each request that carries it.

### Compaction summaries

The session's own model writes the summary, so the conversation, file contents and command output included,
stays on your machine. The summary request is the session's current request, with the same system prompt,
tool definitions and messages, plus one message asking for the summary. The server's prompt cache already
holds all of that, so only the summary itself takes time, not a re-read of the whole conversation. After
compaction the system prompt and tools stay the same, so the new conversation reuses their cache from its
first turn.

Background summaries (written ahead of time, before compaction is due) run only when a separate model writes
them, so they never compete with the session for a local server's single slot. `"compaction": { "background":
false }` turns them off.

Another model named in `agents.compaction.model` writes summaries instead. It reads the whole conversation
from the start, without the session's prompt cache; if it fails, the session's model writes the summary.

To use a free OpenCode model instead, the first preferred one that is available and whose context window is
at least the session model's, opt in with `opencode/free`. **The summary request then contains the whole
conversation, including file contents and command output, and goes to OpenCode's free tier.**

```json
{ "agents": { "compaction": { "model": "opencode/free" } } }
```

### Prompt warm-up

On a local model the slow part of a request is reading the prompt. Release builds send the server the prompt of
your next request ahead of time, so it is already read when you send. Each warm-up is one request built
exactly like the real one, with the same system prompt, tools, history and options, capped at one output
token. Its output is discarded, and it records no session, message, title or usage.

- **New session.** When the interface opens on a new session (not with `--continue` or `--session`), it sends
  the system prompt and tools, about 3,900 tokens (28 seconds on the M6 MacBook), with a placeholder message.
  This happens once per start, after a server started by `autostart` answers.
- **Existing session.** When a session is shown and idle (you open it, or its agent finishes), it sends the
  history with a placeholder message. A new user message changes how Qwen-family templates render the earlier
  turn's reasoning, so without this the next request can read the whole conversation again (see
  [Measuring](#measuring)).
- **While you type.** After a 0.8-second pause, once your draft has grown by 200 characters and at most every
  3 seconds, it sends the history with the draft as the message. The real request reuses everything up to
  where your message differs from the draft.

MoEShift keeps a checkpoint just before the latest user message, so the real request reads only what is new
after it. On a hybrid model such as Qwen 3.8 Flash Next, a draft is reused only once it is longer than about
one batch (512 tokens by default), as with a long paste. Shorter drafts gain only the history.

A warm-up is sent only when the model's server is on this machine (`127.0.0.1`, `localhost`, `[::1]`). At most
one runs at a time, never while a session request runs. It is skipped when the composer's agent or model
differs from the session's, when instructions such as `AGENTS.md` changed since the last step, or when the next
step would compact first. A session starting to run aborts a running warm-up. llama.cpp keeps the part of the
prompt it has read, and notices the abort within about a second, after finishing the batch it is reading.

The trade-off: a warm-up replaces the conversation MoEShift had cached, so switching to an older session reads
that session again. The gain is inferred from llama.cpp's code, not yet measured. `script/shiftcode/cache-probe.mjs`
(see [Measuring](#measuring)) shows the new-session case on your machine as "first request after warm-up".
To turn warm-ups off, in `~/.config/shiftcode/cli.json`:

```json
{ "warmup": false }
```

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

### Long prompt reads

MoEShift reads an uncached prompt at roughly 30–200 tokens per second, so a long session or a changed system
prompt can take minutes before the first token. For a provider whose `baseURL` is on this machine (`127.0.0.1`,
`localhost` or `[::1]`), shiftcode:

- waits for the server without a header timeout. opencode gives up after 5 minutes and retries from the start,
  so a prompt over about 40,000 tokens never finished. A `headerTimeout` in the provider options still applies.
- asks OpenAI-compatible servers to stream their progress (`"return_progress": true` in the request), and shows
  it beside the spinner until the answer starts: tokens read of tokens to read, without the cached ones, the
  percentage and the time left at the rate so far, for example `Prompt 23.0K/46.0K · 50% · 2m 46s left`.

To turn progress off for a server that rejects the field, set it in the provider or model options:

```json
{ "provider": { "moeshift": { "options": { "baseURL": "http://127.0.0.1:8080/v1", "return_progress": false } } } }
```

`"session": { "prompt_progress": false }` in `~/.config/shiftcode/cli.json` hides the display only.

MoEShift's own `timeout` (600 s by default) counts until the first chunk it sends. With progress on, that is the
first progress chunk, sent as soon as the read starts, so the setting only matters when progress is off; then a
read longer than the timeout fails on the server side, and raising it in MoEShift's configuration helps.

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

### Todo list

The `todowrite` tool keeps a plan the interface shows beside the session. It is off by default; turn it on with
`{ "experimental": { "todo": true } }`. It adds about 650 characters to every request. The list is not
re-injected into the conversation: the model's latest `todowrite` call already carries the whole list, so nothing
earlier in the history changes and the prompt cache keeps matching.

### Tool names in Qwen Code's shape

Models follow tools best in the shape they were trained on. Qwen models are trained with
[Qwen Code](https://github.com/QwenLM/qwen-code), so shiftcode can present its core tools under Qwen Code's names
and parameters:

```json
{ "experimental": { "tool_profile": "qwen" } }
```

| opencode | qwen |
|---|---|
| `read` (`path`) | `read_file` (`file_path`) |
| `write` (`path`) | `write_file` (`file_path`) |
| `edit` (`path`, `oldString`, `newString`, `replaceAll`) | `edit` (`file_path`, `old_string`, `new_string`, `replace_all`) |
| `shell` (`workdir`, `background`) | `run_shell_command` (`directory`, `is_background`) |
| `grep` (`include`, `caseSensitive`) | `grep_search` (`glob`, `case_sensitive`) |
| `webfetch`, `websearch`, `todowrite`, `question` | `web_fetch`, `web_search`, `todo_write`, `ask_user_question` |
| `subagent` (`agent`) | `agent` (`subagent_type`) |

Only names and parameter keys change, at the boundary to the model; the tools behave as before (`offset` stays
1-based, grep stays case-sensitive), and sessions, permissions and the interface keep the opencode names. It adds
about 100 characters to the first request. The default is `"opencode"`.

To compare variants, run the same tasks with two configs that differ only in these settings, for example A
`{}` and B `{ "experimental": { "tool_profile": "qwen", "todo": true } }`, with the eval suite or the
[trace proxy](#measuring), and keep the default until the results favor a change.

### When the model is stuck

A local model in a loop, running the same failing test or missing the same edit again and again, costs minutes
per round. Before each step shiftcode looks at what the model did since your last message for these signals:

| Signal | Default |
|---|---:|
| The same shell command failing with the same output (timings and timestamps aside), counting only its own runs | 3 times in a row |
| Edits of one file whose `oldString` did not match (or patches that failed to apply), with no successful edit of it in between | 3 |
| The same tool call with the same arguments and the same result, with no file changed in between | 3 |
| Steps in a row that run tools, change no file, and include at least two failures | 12 |

A test loop whose output changes each run (red, different red, green) does not count. The first time a signal
fires, shiftcode adds a short note at the end of the conversation, such as "You've run `bun test` 3 times with the
same failure. Step back: re-read the error, state a hypothesis about its cause, then change your approach". It
shows in the session as "Stuck check: …". The note goes after everything the model has already read, so the
cached prompt is reused and only the note is new.

If a signal fires again after the note, at half the count (2, 2, 2 and 6 steps), shiftcode asks you:

- **Hand off to Claude Code**: shows a brief with the goal, what was tried, the latest failing output and the files
  involved, and tells the model to pass it to the `claude_code` tool. The run still asks for your approval like any
  other, since it uses your Claude plan. Offered only when `claude` is installed and the tool is not denied.
- **Stop and let me steer**: ends the turn without another model request; your next message continues.
- **Keep going**: the model continues, and the counts start over.

A subagent has no one watching it, so instead of asking, it is told to stop and report what it tried; its parent
decides what comes next. To tune the counts or turn this off:

```json
{ "experimental": { "stuck": { "command_failures": 4, "edit_misses": 3, "repeat": 3, "idle_steps": 15 } } }
```

```json
{ "experimental": { "stuck": { "enabled": false } } }
```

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
`GET /api/experimental/egress/session/<sessionID>` returns it as JSON. Deleting a session deletes its entries.

It cannot see traffic that does not go through shiftcode itself: a local (stdio) MCP server or a shell command
can reach the network on its own, Code Mode's `fetch` and voice input are not recorded, and a provider loaded
through an AI SDK package that shiftcode has no native route for is listed under its provider name as external,
since its real address is not known.

**Compaction stays local by default.** Release builds summarize with the session's own model. If you opt in to a
cloud model (`"agents": { "compaction": { "model": "opencode/free" } }`), the whole conversation goes to that
provider and is listed here (see [Compaction summaries](#compaction-summaries)).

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
chat request's size, tools, the server's own prompt and generation timings (llama.cpp `timings`, or `usage`
from servers without them), the tool calls the model made and which of the previous step's tool results
look like failures or edit misses:

```sh
node script/shiftcode/trace-proxy.mjs 8090 http://127.0.0.1:8080 trace.jsonl
```

Point the harness at `http://127.0.0.1:8090/v1` and read `trace.jsonl`. `prompt_n` is the prompt tokens the
server had to process and `cache_n` those it reused from its cache.

`script/shiftcode/cache-probe.mjs` talks to MoEShift directly and measures how many prompt tokens it reads
again at each kind of boundary shiftcode produces, from the server's own `timings` (`prompt_n` read,
`cache_n` reused) and `usage.prompt_tokens`:

```sh
node script/shiftcode/cache-probe.mjs http://127.0.0.1:8080/v1   # model: the first one /v1/models lists
```

It sends a conversation shaped like shiftcode's (a system prompt of a few thousand characters, five tools,
streaming, assistant messages replayed with their `reasoning_content` and tool calls, a file read early on so
the whole conversation is much larger than the last turn) with a short output cap, and prints one line per
case: a tool-loop step, a new user message after a turn with reasoning, a harness notice sent as a user
message (how subagent results and system updates arrive), the history with `reasoning_content` left out,
a warm-up followed by a different conversation with the same system prompt and tools, and a changed tool
list, which always reads everything and calibrates the rest. For example:

```
new user message after reasoning     read 3,895 of 3,895 tokens again (reused 0, 39.0 s): whole conversation
first request after warm-up          read 23 of 1,367 tokens again (reused 1,344, 0.2 s): only the new part
```

Each case is measured against the request just before it. Qwen-family chat templates render `<think>` blocks
only for assistant messages after the latest user message, so a new user message can change earlier turns
and force a full read; the probe shows whether it does on the model you run. A run takes a few minutes and
replaces the conversation MoEShift has cached.

### Prefill and cache hits in the interface

When the server reports llama.cpp `timings` (MoEShift and llama.cpp do), shiftcode shows what each turn cost in
prompt processing. Cloud APIs report no timings, so nothing extra appears for them.

After each turn, beside the agent, model and duration:

```
Build · Qwen 3.8 Flash Next · 41.2s · 3.1K new · 92% cached · 14.0s prefill · 18 tok/s
```

- **new**: prompt tokens the server processed for the turn, summed over its steps (every tool call adds a step and a
  request).
- **cached**: the share of the turn's prompt the server reused from its cache instead of processing again.
- **prefill**: the time it spent processing the new tokens, which is the wait before output starts.
- **tok/s**: generation speed as the server measured it.

Below 100 columns only the cache share and prefill time remain, and below 60 neither does. The prompt footer shows the
session's total prefill time; the sidebar adds its cache share and the tokens processed.

**Reading a cache miss.** Each request repeats the previous one and adds what is new: your message, the model's last
answer, tool output. While the cache holds, **new** stays about that size and a turn's prefill takes seconds. A miss
shows as **new** close to the whole context (the sidebar's token count) and a prefill time of tens of seconds or
minutes on a turn that added little. A turn's later steps reuse what its first step just processed, so a turn with a
miss can still show around 50% cached: read **new** and **prefill**, not only the percentage. Usual causes:

- Another request used the server's slot in between: a second session or a subagent on the same server, or a title or
  summary written by the session's model.
- Something early in the prompt changed: the tool list (an MCP server connected) or the system prompt. Compaction does
  this on purpose: the summary replaces the history, so the next turn reads it fresh.
- The server restarted or reloaded the model.

A large **new** count with a high cache share is not a miss: a long file read or command output is new prompt that has
to be processed once.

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
