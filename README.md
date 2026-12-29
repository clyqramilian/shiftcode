# ShiftCode

OpenCode's interface, a lean agent, any inference runtime.

ShiftCode is a fork of [OpenCode](https://github.com/anomalyco/opencode) for coding with models you run yourself. It
keeps OpenCode's terminal interface, sessions, permissions, model picker, themes, keybindings, plugins, MCP and Code Mode.
It changes what an agent sends to the model, and what the harness does behind your back:

- **Core** is the default agent: read, edit, write, shell, grep and glob, with a short prompt. Build and Plan are
  OpenCode's own, one Tab away.
- **One request at a time.** Session titles come from your first message, and summaries are written only when compaction
  is due. Neither competes with your session for a local server's slot.
- **No cloud by accident.** A model nobody chose is used only if it is on your machine or network. ShiftCode never starts
  a server and needs no particular one.
- **Local telemetry.** After a turn: new and cached tokens, time to first token, prefill and decode speed, as the server
  reported them.

It works with anything OpenCode does: Splash, llama.cpp, LM Studio, Ollama, vLLM, Caldera and other OpenAI-compatible
servers, and cloud providers when you pick one.

|                                                |                                                            |
| ---------------------------------------------- | ---------------------------------------------------------- |
| [Local models](docs/shiftcode/local-models.md) | Provider configuration, context limits, titles, timeouts   |
| [Migrating](docs/shiftcode/migration.md)       | From ShiftCode 0.1–0.3 or from OpenCode                    |
| [Benchmark](docs/shiftcode/benchmark.md)       | The 12-task suite, how to run it, results                  |
| [Fork maintenance](docs/shiftcode/upstream.md) | Every patch on top of upstream, and how to merge a release |

## Build

Needs [Bun](https://bun.sh) 1.4.4 or newer.

```sh
script/shiftcode/build.sh                 # the command `shiftcode`
script/shiftcode/build.sh shiftcode-next  # a test build that shares nothing with an installed one
```

The script prints the binary's path and installs nothing.

Based on OpenCode 2.7.0. MIT, like OpenCode; see [LICENSE](LICENSE).
