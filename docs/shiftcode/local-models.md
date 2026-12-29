# Local models

ShiftCode reads `~/.config/shiftcode/shiftcode.json`, and `shiftcode.json` or `.shiftcode/` in a project. The format is
OpenCode's. A local server is an ordinary provider: ShiftCode has no engine-specific code and starts nothing.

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

| Server                     | `baseURL`                   | Notes                                                                             |
| -------------------------- | --------------------------- | --------------------------------------------------------------------------------- |
| llama.cpp (`llama-server`) | `http://127.0.0.1:8080/v1`  | Set `limit.context` to the server's `--ctx-size`                                  |
| LM Studio                  | `http://127.0.0.1:1234/v1`  | Found without configuration while it runs                                         |
| Ollama                     | `http://127.0.0.1:11434/v1` | Found without configuration while it runs. Raise its context length on the server |
| vLLM                       | `http://127.0.0.1:8000/v1`  | Found without configuration while it runs                                         |
| Caldera, others            | The server's `/v1` address  | Any OpenAI-compatible chat endpoint with tool calling                             |

Reasoning settings differ per model. Keys in a variant that OpenCode doesn't know go into the request body as they are,
for example `{ "chat_template_kwargs": { "enable_thinking": false } }`.

## Context

`limit.context` is what ShiftCode believes about the server, and it never lowers it. Set it to what the server really
serves: too high and requests fail, too low and sessions compact early.

Automatic compaction starts at 85% of `limit.input` (or of `limit.context` without one). With the limits above that is
about 195,000 tokens. To use more of the window, reserve less:

```json
{ "compaction": { "buffer": 16000 } }
```

which moves it to about 213,000 and still leaves room for a 32,768-token answer. `"compaction": { "auto": false }`
leaves compaction to `/compact`.

## What ShiftCode does differently for local servers

These apply when `baseURL` is on this machine or a private network (loopback, RFC 1918, Tailscale, `*.local`).

- **No response-header timeout.** A long uncached prompt can take minutes before the first byte. OpenCode gives up after
  five. `options.headerTimeout` (milliseconds) sets one; `options.chunkTimeout` limits the gap between chunks.
- **Prompt progress.** Requests carry `return_progress: true`, llama.cpp's field, and the interface shows how much of the
  prompt has been read. Servers that don't know the field ignore it. If one rejects it, set
  `options.return_progress` to `false`.
- **Turn metrics**, from llama.cpp's `timings` when the server sends them. Nothing is estimated: a number the server did
  not report is not shown.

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
