<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/shiftcode-icon-dark.svg">
  <img src=".github/assets/shiftcode-icon-light.svg" alt="ShiftCode icon" width="96" height="96">
</picture>

# ShiftCode

OpenCode's interface, a lean agent, any inference runtime.

**[shiftcode.clyqra.com](https://shiftcode.clyqra.com)**

ShiftCode is a fork of [OpenCode](https://github.com/anomalyco/opencode) for coding with models you run yourself. You get
OpenCode's terminal interface, sessions, permissions, themes, keybindings, plugins, MCP and Code Mode. The agent
underneath sends the model far less, because on your own hardware you wait for every token it has to read.

It works with Splash, llama.cpp, LM Studio, Ollama, vLLM, Caldera and other OpenAI-compatible servers, and with cloud
providers when you choose one. No server is required, and ShiftCode never starts one.

## What is different

|                            | OpenCode 2.7.0                                        | ShiftCode                                                                                           |
| -------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Default agent              | Build, with 11 tools                                  | Core, with 6: read, edit, write, shell, grep, glob. Build and Plan are one Tab away                 |
| First request              | 25,815 characters                                     | 5,576 characters                                                                                    |
| Session titles             | A second request to a model                           | Your first message, with no request                                                                 |
| When no model is chosen    | May pick a cloud model                                | Uses one on your machine or network, or asks                                                        |
| Cloud model catalog        | Downloaded at startup                                 | Off until you turn it on, which saves about 100 MB of memory                                        |
| Slow local prompts         | Gives up after five minutes without a response        | Waits, and shows how much of the prompt has been read                                               |
| After a turn               | Tokens and speed                                      | Also new and cached tokens, time to first token, prefill and decode speed, if reported              |
| A model going in circles   | Keeps going                                           | Is told to step back, then to stop and report                                                       |
| Context size               | What you configure, or what the model was trained for | What the server really serves. ShiftCode never lowers a size you set, and warns when it is too high |
| Small context windows      | At 32k, compacts at half the window                   | Compaction and file reads are sized by the window, from 8k up                                       |
| Something is misconfigured | An error from the server                              | `shiftcode doctor` names the line to change                                                         |

Permissions work as in OpenCode and apply to Core too.

## Does it help?

On 12 small coding tasks with Claude Sonnet 5.6, three runs each, ShiftCode Core and stock OpenCode both passed 33 of 36.
Core generated 9% fewer tokens, sent 49% fewer cached prompt tokens and finished 7% sooner.

**That was a cloud model.** On a local one, Muse Glimmer 1.5 30B on an M6 Mac, ShiftCode Core passed 11 of 12 tasks in one run
each. No other harness has been run on it yet, so how much faster ShiftCode is there is still an open question. Core's prompt
was also chosen on these same tasks. The [benchmark page](docs/shiftcode/benchmark.md) has the full results, a partial
comparison with Pi, and how to run it on your own server.

## Install

On an Apple Silicon Mac, with [Homebrew](https://brew.sh):

```sh
brew install clyqramilian/tap/shiftcode
```

`brew upgrade shiftcode` updates it. **Coming from 0.2 or 0.3, [read this first](docs/shiftcode/migration.md)**: the new
version upgrades your session database, and the old one cannot open it afterwards. Each version is also a
[GitHub release](https://github.com/clyqramilian/shiftcode/releases).

ShiftCode does not update itself, because OpenCode's updater would install OpenCode over it.

### From source

Needs [Bun](https://bun.sh) 1.4.4 or newer. Only Apple Silicon has been tested.

```sh
git clone https://github.com/clyqramilian/shiftcode && cd shiftcode
script/shiftcode/build.sh
```

The script installs nothing. It prints the path of the binary; copy that to a directory on your `PATH`.

## Set up a model

Ollama, LM Studio and vLLM are found while they run, and so is any OpenAI-compatible server on port 8080 or 8000 that says
how much context it serves, such as llama.cpp and Splash. For any other server, describe it in
`~/.config/shiftcode/shiftcode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "model": "local/my-model",
  "provider": {
    "local": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "My server",
      "options": { "baseURL": "http://127.0.0.1:8080/v1" },
      "models": {
        "my-model": { "name": "My model", "tool_call": true, "limit": { "context": 262144, "output": 32768 } }
      }
    }
  }
}
```

Use the model ID your server lists at `/v1/models`, and set `context` to what it really serves. `shiftcode doctor` checks
both. Then run `shiftcode` in a project.

The format is OpenCode's, but ShiftCode has its own config, sessions and background service, so the two can be installed
side by side.

## Choosing an agent

- **Core** for most work on a local model. It gets the tools of the MCP servers you
  connect, and no skills or subagents unless you [add them](docs/shiftcode/local-models.md#agents-and-tools).
- **Build** when you want everything OpenCode's agent has.
- **Plan** to look without changing files.

Pick when the session starts. Switching between Build and Plan keeps the server's cached prompt, but switching to or from
Core makes it read the conversation again.

## More

- [Local models](docs/shiftcode/local-models.md): Splash and other servers, context limits, titles, memory, T3 Code
- [Migrating](docs/shiftcode/migration.md): from ShiftCode 0.1–0.3 or from OpenCode
- [Benchmark](docs/shiftcode/benchmark.md): the tasks, the results and how to run them
- [Fork maintenance](docs/shiftcode/upstream.md): every patch on top of OpenCode, what was left out, and how to update

Based on OpenCode 2.7.0 and not affiliated with its authors. MIT, like OpenCode; see [LICENSE](LICENSE).
