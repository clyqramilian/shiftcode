# Local models

ShiftCode reads `~/.config/shiftcode/shiftcode.json`, and `shiftcode.json` or `.shiftcode/` in a project. The format is
OpenCode's. A local server is an ordinary provider, and ShiftCode starts nothing.

## Checking the setup

```sh
shiftcode doctor
```

checks the config files and the model servers, and names the setting to change when something is wrong:

```
ok    config   /Users/me/.config/shiftcode/shiftcode.json
ok    model    box/qwen3-coder
fail  server   box  http://127.0.0.1:8080  has no model list; the address is incomplete
               set provider.box.options.baseURL to "http://127.0.0.1:8080/v1" in /Users/me/.config/shiftcode/shiftcode.json
fail  context  box/qwen3-coder  the server serves 32,768 tokens, but ShiftCode assumes 262,144 tokens
               set provider.box.models.qwen3-coder.limit.context to 32768 in /Users/me/.config/shiftcode/shiftcode.json

2 to fix
```

It looks for a config file that doesn't parse (ShiftCode runs without it and only logs that), a selected model that
doesn't exist (the default agent's own model, if it has one, or else `model`), an address without `http://`, a server that can't be reached, wants a key or is still loading, a model ID the server doesn't have, and a
context that is smaller than configured or too small for an agent. A context the server doesn't report is called "not
reported". Core's first request is taken as 2,200 tokens, the median of 12 benchmark tasks on a 30B model. Of Ollama and LM Studio it also asks their own APIs, which know the context of a loaded model.

These checks only read metadata and load no model. Two more do generate text:

| Option    | What it does                                                                                                                                                                                                          |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--tools` | Asks the selected model for one tool call. It passes only if the call arrives as a structured call, and tells a call written as text (the server's tool parser is off) from no call at all                            |
| `--speed` | Sends two requests that start alike, and reports how much of the second came from the prompt cache and the speeds in llama.cpp's `timings`. Without those it gives the measured time to the first token and no speeds |

`--json` prints the same as JSON. The exit code is 1 if something needs fixing and 0 if there are only warnings. Keys,
passwords and headers are never printed, also where a server repeats them, and only addresses on this machine or the local network are contacted.

## Found without configuration

| Server                                                  | Where      | Provider     |
| ------------------------------------------------------- | ---------- | ------------ |
| Ollama                                                  | port 11434 | `ollama`     |
| LM Studio                                               | port 1234  | `lmstudio`   |
| vLLM                                                    | port 8000  | `vllm`       |
| Splash, SGLang and other OpenAI-compatible servers      | port 8000  | `local-8000` |
| llama.cpp (`llama-server`) and other compatible servers | port 8080  | `local-8080` |

ShiftCode looks every 30 seconds, on this machine only. A server on 8080 or 8000 is listed when `GET /v1/models` says how
much context it serves (`context_length`, `max_model_len` or llama.cpp's `meta.n_ctx`). If a provider in your config
already uses that port, at `localhost` or at this machine's own name or address, only yours is listed. A server on
another port needs a provider in your config.

A server that is down or restarting keeps its models in the list. They go away when something else answers on its port.

Some models behind a local address run in a cloud: Ollama's cloud models, and everything listed by a gateway to cloud
providers. You can select them, but ShiftCode never picks one by itself. It takes a server for a gateway when its list
has prices or models such as Claude, Gemini or GPT-5.

To stop looking at a port, turn its plugin off:

```json
{ "plugins": ["-shiftcode.provider.local-8080", "-shiftcode.provider.local-8000"] }
```

Reasoning levels are offered when the server names them. Splash, Ollama and LM Studio do.

## Splash

```json
{
  "$schema": "https://opencode.ai/config.json",
  "model": "splash/meta-models/Muse-Glimmer-1.5-30B-GGUF:INT4-Q4_K",
  "provider": {
    "splash": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Splash (this Mac)",
      "options": { "baseURL": "http://127.0.0.1:8000/v1" },
      "models": {
        "meta-models/Muse-Glimmer-1.5-30B-GGUF:INT4-Q4_K": {
          "name": "Muse Glimmer 1.5 30B",
          "reasoning": true,
          "tool_call": true,
          "variants": {
            "low": { "reasoningEffort": "low" },
            "medium": { "reasoningEffort": "medium" },
            "high": { "reasoningEffort": "high" },
            "xhigh": { "reasoningEffort": "xhigh" }
          },
          "limit": { "context": 262144, "input": 229376, "output": 32768 }
        }
      }
    }
  }
}
```

## Other servers

Change `baseURL` and the model IDs. The ID is whatever `GET /v1/models` lists.

| Server                     | `baseURL`                   | Notes                                                               |
| -------------------------- | --------------------------- | ------------------------------------------------------------------- |
| llama.cpp (`llama-server`) | `http://127.0.0.1:8080/v1`  | Set `limit.context` to the server's `--ctx-size`                    |
| LM Studio                  | `http://127.0.0.1:1234/v1`  | Found without configuration                                         |
| Ollama                     | `http://127.0.0.1:11434/v1` | Found without configuration. Raise its context length on the server |
| vLLM                       | `http://127.0.0.1:8000/v1`  | Found without configuration                                         |
| Caldera, others            | The server's `/v1` address  | Any OpenAI-compatible chat endpoint with tool calling               |

Reasoning settings differ per model. Keys in a variant that OpenCode doesn't know go into the request body as they are,
for example `{ "chat_template_kwargs": { "enable_thinking": false } }`.

## Starting up, and when something is missing

Local servers are found in the background, so the first command after a start waits up to five seconds for the model it
needs. Once the model is listed there is no wait. If the configured model is missing, the wait ends about a second after
another local model is found. A name given with `--model` gets the full wait, unless its provider already lists others.

- **No model chosen.** ShiftCode takes the first local model that can call tools, and any local model if none says it
  can. vLLM never reports tool support. Models that a local server passes on to a cloud, such as Ollama's
  `gpt-oss:120b-cloud`, are listed but only used when you choose them.
- **The configured model doesn't exist.** Another local model is used, and `shiftcode run` and the interface say so once:
  `ollama/qwen3:9b, the configured model, is not available. Using ollama/qwen3:8b instead.` A model named with `--model`
  is never replaced; the error lists that provider's models.
- **Nothing is listening.** After three quick tries (about four seconds) the turn ends with
  `Nothing is listening at http://127.0.0.1:8080. Start the server or fix baseURL.`
- **The server is still loading its model.** A 503 that says so, as llama.cpp sends, is retried every ten seconds for up
  to 15 minutes. Escape stops it.
- **A host name that doesn't resolve** is retried for about a minute and a half instead of an hour.

The model picker shows the context size of local models, and `no tools` for those that can't call tools.

## Context

ShiftCode compacts a session before it outgrows the model's context, so it has to know what the server really serves,
which is often far less than the model was trained for. Ollama doesn't report an error when a prompt is too long: it drops
the oldest messages.

| Server        | What ShiftCode uses                                                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ollama        | The model's `num_ctx` or `OLLAMA_CONTEXT_LENGTH`. Without either, the automatic size it was last loaded with, and 32,768 until it has been loaded |
| LM Studio     | The size the model is loaded with, or was last loaded with. 8,192, LM Studio's default, until it has been loaded                                  |
| Other servers | What the server reports                                                                                                                           |

The two estimates are replaced within 30 seconds of the model loading. A size another program asked Ollama for
(`num_ctx` in its request) doesn't change what ShiftCode uses, because Ollama loads the model again for ShiftCode. To get more context, raise it on the server:
`OLLAMA_CONTEXT_LENGTH=65536 ollama serve`, or the context length setting in LM Studio.

For a server in your config you can leave `limit.context`, image input and reasoning variants out: ShiftCode asks the
server at `baseURL` for them. What you do set always wins. If `limit.context` is higher than what the server serves,
ShiftCode warns once and keeps your number. Lower it, or start the server with more.

### Small windows

ShiftCode sizes compaction and file reads by the model's context window (`limit.input`, or `limit.context` without one):

| Window  | Compaction starts at | Room planned for the summary | One page of a file |
| ------- | -------------------- | ---------------------------- | ------------------ |
| 8,192   | 6,144 (75%)          | 1,024                        | 3 KB               |
| 16,384  | 12,288 (75%)         | 2,048                        | 6 KB               |
| 32,768  | 24,576 (75%)         | 4,096                        | 12 KB              |
| 65,536  | 49,536 (76%)         | 8,000                        | 24 KB              |
| 131,072 | 111,412 (85%)        | 9,830                        | 48 KB              |
| 262,144 | 222,823 (85%)        | 16,000                       | 50 KB              |

Everything but the page is in tokens. The summary never gets more than `limit.output`. A longer file is read page by page;
the model is told where to continue.

- The summary request repeats the conversation unchanged, so a server with a prefix cache reads little of it again: at
  most 45% in tests with windows from 8k to 64k.
- Beside the summary, up to 15,000 tokens of the latest messages stay word for word, or a quarter of what the system
  prompt and tools leave free if that is less. `compaction.keep.tokens` sets another number.
- A message you just sent stays word for word as long as it fits, even if it is what sets off compaction.
- A summary that runs out of room is tried again with less of the conversation, at most twice.

If compacting can't get below the starting point, for example because of a long `AGENTS.md` or many MCP tools, ShiftCode
uses the rest of the window and compacts when that is full. It stops with an error only when the system prompt, the tools
and your message don't fit the window. Give the model more context then, turn off MCP servers you don't need, or shorten
`AGENTS.md`. A message that was refused doesn't block the session: send a shorter one.

To use more of the window before compacting, reserve less. This moves the start at 262,144 to about 246,000:

```json
{ "compaction": { "buffer": 16000 } }
```

`"compaction": { "auto": false }` leaves compaction to `/compact`.

## What ShiftCode does differently for local servers

These apply when `baseURL` is on this machine or a private network (loopback, RFC 1918, Tailscale, `*.local`).

- **No response-header timeout.** A long uncached prompt can take minutes before the first byte. OpenCode gives up after
  five. `options.headerTimeout` (milliseconds) sets one; `options.chunkTimeout` limits the gap between chunks.
- **Prompt progress.** Requests carry `return_progress: true`, llama.cpp's field, and the interface shows how much of the
  prompt has been read. Servers that don't know the field ignore it. If one rejects it, set
  `options.return_progress` to `false`.
- **Turn metrics**, from llama.cpp's `timings` when the server sends them. Nothing is estimated: a number the server did
  not report is not shown.
- **Tool calls written as text.** Some servers don't recognize a model's tool call and pass it on as text. ShiftCode never
  runs such a call, because the same text can come from a file the model quotes. When an answer ends with a complete call
  to an offered tool, in the Hermes (`<tool_call>`), Qwen (`<function=…>`) or Mistral (`[TOOL_CALLS]`) format or as bare
  JSON, the answer stays as it is and the model is told once per user message that the call was not run and that it
  should use the tool interface. If you see this note often, the server's tool-call parser needs setting up; see below.
- **Reasoning in the answer.** A `<think>` block at the very start of an answer is shown as reasoning. It goes back to
  the server as it was written, so the prompt cache still matches. If the tag never closes, the model is asked once for a
  visible answer; if it doesn't close it that time either, the text is shown as the answer.
- **`tool_choice: "auto"`** goes with requests that offer tools. It is already the default in llama.cpp, vLLM and Splash,
  and Ollama ignores it, but some gateways only parse tool calls when it is there.
- **A server that is loading its model** (503 with "Loading model" or "is loading") is retried for up to 15 minutes, at
  the pace its `Retry-After` asks for. A model that failed to load is retried like any other error.

Set up the server for tool calls, because only the server knows its model's format: `--jinja` for llama.cpp;
`--enable-auto-tool-choice` and `--tool-call-parser` for vLLM, which refuses requests with tools without them.

## Help for small models

These apply to every model and add nothing to the prompt.

- **Names from other harnesses work.** A call to `Read`, `read_file`, `write_file`, `str_replace`, `run_shell_command`,
  `ls`, `search_file_content` and similar runs the tool it means, with its arguments renamed. Permissions are those of
  the tool that runs, and a tool the agent doesn't have stays out of reach. For any other name the error lists the tools
  the agent has. A plugin's tool that replaces a built-in one gets its arguments as the model wrote them.
- **Shell timeouts in seconds.** A `timeout` of up to 120, or of whole minutes such as 300, is read as seconds.
  Anything else, such as 500, is milliseconds, and so is `timeout_ms`.
- **Errors that say what is wrong with an edit.** If `oldString` isn't in the file because it has the `12: ` of a read
  result, or because it was escaped twice (`\\n`, `\"`), the error says so. ShiftCode never guesses the edit that was
  meant: files have lines such as `443: web` too.
- **Absolute globs.** `glob` patterns and grep's `include` may be absolute paths inside the searched directory.
- **Short errors.** A call with invalid arguments gets back the first 200 characters of each string, not a whole file.

### When a model goes in circles

ShiftCode leaves the model a note when

- a command fails 3 times in a row with the same output, times and durations aside, or 6 times in a row with failures it
  had already given. A failure not seen before restarts the count,
- 3 edits of a file in a row fail,
- the same call returns the same result 3 times with no file changed in between, or
- 12 steps change nothing and keep failing.

If the same thing goes on for half as long again, the model is told to stop and report. Getting past it, by a passing
run, a new failure or a successful edit, clears the note. Commands that start with `sleep` are polls and don't count as
repeats.

## Titles and summaries

A session is named after its first message, without a model request. To have a small model write titles, name one:

```json
{ "agents": { "title": { "model": "lmstudio/qwen/qwen3.5-0.8b" } } }
```

`small_model` from older configs still works. If that model fails, the first message is used; the session's own model is
never asked. Compaction uses the session's model, whose cache already holds the conversation. `agents.compaction.model`
names another one, and `"compaction": { "background": true }` writes summaries ahead of time as OpenCode does.

## Cache warming

Off, as in OpenCode, unless you set `warming`. Leave it off on a server with one slot or a small cache: a keep-alive
request can evict another session. The new-session and typing warm-ups of ShiftCode 0.3 are gone, because Core's prompt
is small enough that they saved little.

## In T3 Code

Add a second OpenCode provider and set its binary path to ShiftCode, leaving the server URL empty. T3 starts the server
itself. ShiftCode reports its version as OpenCode's plus its own (`2.7.0+shiftcode.0.4.0.1`), because T3 and other clients
read OpenCode's version to choose a protocol.

## Memory and cloud models

OpenCode downloads and unpacks a catalog of every cloud model at startup. ShiftCode leaves it off, which saves about
100 MB. Providers written out in your config with a `baseURL` and `models` don't need it, and neither do LM Studio, Ollama
and vLLM while they run.

Cloud providers known only by name, such as `anthropic/…` or `opencode/…`, do need it, and so does the full list in
`/connect` and the model picker. To turn it on:

```json
{ "plugins": ["opencode.models.dev"] }
```

Measured with the interface open and one finished task, on an M6 with macOS 27.3:

|                               | Catalog on | Catalog off (default) |
| ----------------------------- | ---------: | --------------------: |
| Private memory after the task | 361–389 MB |            274–279 MB |
| Peak resident memory          | 819–847 MB |            548–562 MB |

Resident memory counts the 200 MB program once for the interface and once for its server, though they share it, so
private memory is the better guide. What remains is mostly the runtime and code of those two processes.

## Agents and tools

Core carries its six tools and those of the MCP servers you connect. Each MCP tool's description and parameters are part of
every request, so on a local model connect only servers you use, or deny tools you don't need:

```json
{ "permissions": [{ "action": "github_delete_*", "resource": "*", "effect": "deny" }] }
```

T3 Code connects a server with over 80 tools. Of those Core carries only the ones that delegate tasks and work with other
threads and machines. To add another, name it for Core, for example `t3-code-*_html_render`.

A top-level `allow` permission says what agents may do; it does not add other built-in tools to Core. To add one, say so
for Core:

```json
{ "agents": { "core": { "permissions": [{ "action": "execute", "resource": "*", "effect": "allow" }] } } }
```

`execute` is Code Mode. With it MCP tools leave the request: the prompt lists the servers' names, and the model searches
for the tools it needs, which is smaller with many tools and harder for a small model. `skill` adds the skills list, `subagent` delegation. Ask and deny rules always apply to every agent, Core included.

Switching between Build and Plan keeps the cached prompt. Switching between Core and Build changes the tool list, so the
server reads the conversation again: choose when the session starts. `"default_agent": "build"` changes the default.

Command output is cut to its start and end at 12 KB, with the full text in a file; `tool_output.max_bytes` changes that.
