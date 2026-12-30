# Fork maintenance

ShiftCode is upstream OpenCode plus a short series of commits. It was rebuilt on v2.7.0 by replaying what was still
needed from ShiftCode 0.3 (77 commits on v2.4.3), not by merging it: about 90 files conflicted, most of them in patches
that upstream had since made unnecessary or that existed only for MoEShift.

## How it stays small

- **Identity is a build flag.** `packages/util/src/product.ts` holds the names. Only `script/shiftcode/build.sh` defines
  `SHIFTCODE_APP`, so in tests and `bun dev` the code is upstream's and upstream's tests run unmodified.
- **Behavior is built-in plugins.** `packages/core/src/plugin/shiftcode.ts` uses the hooks external plugins have, and is
  active only on channels named `shiftcode` or `shiftcode-*`.
- Patches to upstream files carry a `shiftcode:` comment. `git grep -n 'shiftcode:'` lists them.

## Patches

| Patch                                                                                 | Where                                                                                                                                                   | Why upstream's hooks are not enough                                                                        |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Names, directories, logo, no self-update                                              | `product.ts` and its imports                                                                                                                            | Config and data paths are constants. Upstream's updater would install OpenCode over ShiftCode              |
| Core agent, titles, stuck check, argument names, edit feedback, local-server defaults | `plugin/shiftcode.ts`, `session/stuck.ts`, four lines in `plugin/internal.ts`                                                                           | None needed                                                                                                |
| MCP tools for Core                                                                    | `plugin/shiftcode-core.ts`; `tool/mcp.ts` lists its tools and reloads the agents, one rule in `session/context.ts`                                      | Rules can't follow the MCP registry, and full access moves MCP tools into `execute`                        |
| Never pick a cloud model by itself, prefer one with tools                             | `LocalServer.pick` in `util/local-server.ts`; one call each in `model.ts`, `model-resolver.ts`, `acp/catalog.ts`, TUI `context/local.tsx`               | No hook decides the fallback model                                                                         |
| What a server really serves                                                           | `util/served-model.ts`, `plugin/shiftcode-served.ts`, `plugin/provider/{local,ollama,lmstudio}.ts`                                                      | Ollama's trained maximum was taken for its context, a bug worth sending upstream. The rest is a plugin     |
| Compaction and read pages sized by the window                                         | `session/compaction.ts` (the `scaled` setting), `tool/read-filesystem.ts`, `tool/plugin/read.ts`, `session/runner/llm.ts`                               | No hook sets the threshold, the summary's room or a page's size                                            |
| Longer wait for MCP servers that are connecting                                       | One constant in `mcp/index.ts`                                                                                                                          | A constant. A server that joins late changes the tool list and the cached prompt                           |
| One-shot commands wait for discovery and report a replaced model                      | `cli/services/plugin-startup.ts`; one call each in `run/run.ts`, `handlers/models.ts`; an effect in TUI `context/local.tsx`                             | The server never waits, clients do                                                                         |
| Retry schedules and messages for local servers                                        | `model-retry.ts`, `session/to-session-error.ts`, `session/runner/model.ts`                                                                              | The `session.retry` hook sees neither the URL nor the error code, and can't extend the retry count         |
| Loose tool calls, leading `<think>`, more overflow messages                           | `ai/.../openai-chat.ts`, `ai/utils/leading-think.ts`, `ai/provider-error.ts`; not mirrored in `ai-rs`, which ShiftCode doesn't ship                     | The parser runs before any hook                                                                            |
| Note about a tool call written as text, which never runs                              | `session/text-tool-call.ts`, `session/runner/{step,llm}.ts`                                                                                             | A hook can't continue a finished turn                                                                      |
| Tool and argument names of other harnesses                                            | `tool/alias.ts`, used by `plugin/shiftcode.ts` and `session/stuck.ts`                                                                                   | None needed                                                                                                |
| Offered tools in the "No tool named" error                                            | `tool.ts`                                                                                                                                               | A hook doesn't know what the request offers                                                                |
| Hints for missed and ambiguous edits                                                  | `tool/plugin/edit.ts`                                                                                                                                   | Upstream #77028 (3ba3f1a5e4) plus two hints. Drop the first part at the next release that has it           |
| Clipped arguments in errors, absolute globs                                           | `tool/runtime.ts`, `ripgrep.ts`                                                                                                                         | Fixes, worth sending upstream                                                                              |
| vLLM's Rust frontend                                                                  | `plugin/provider/vllm.ts`                                                                                                                               | Upstream #69090 (6a832fb957), drop at the next release                                                     |
| `shiftcode doctor`                                                                    | `cli/src/commands/handlers/doctor*`; one entry each in `commands.ts` and `cli/src/index.ts`, only in ShiftCode builds so `cli-rs` fixtures don't change | CLI commands can't be added by a plugin                                                                    |
| 12 KB tool output, short skill descriptions                                           | One constant each in `tool-output.ts`, `skill/instructions.ts`                                                                                          | `tool_output` has no default a plugin can set for shell                                                    |
| Cloud catalog off by default, loaded on first use                                     | `plugin/internal.ts`, `plugin/supervisor.ts`, `models-dev.ts`, `openai-subscription-models.ts`; hints in `runner/model.ts` and the connect dialog       | Built-in plugins are all on unless config removes them, and removing this one still downloaded the catalog |
| Server timings and prompt progress                                                    | `ai/.../openai-chat.ts`, `ai/.../events.ts`, session schema, stream publisher, TUI                                                                      | Unknown stream fields are dropped by the parser                                                            |

## Dropped because upstream covers it

| ShiftCode 0.3                                                           | Upstream 2.7.0                         |
| ----------------------------------------------------------------------- | -------------------------------------- |
| Summaries by the session's own model, reusing its cached prompt         | Default behavior                       |
| Head and tail of long shell output                                      | `ToolOutput.keepEnds`                  |
| Closest lines after a missed edit; expected parameters after a bad call | In the edit tool and `tool/runtime.ts` |
| Numbers and lists sent as strings                                       | `opencode.tool.input.repair`           |
| Code Mode lists namespaces, not whole catalogs                          | `codemode/catalog.ts`                  |
| LM Studio, Ollama and vLLM discovery                                    | Provider plugins                       |
| Cache share and tokens per second in the interface                      | Sidebar, prompt footer, turn footer    |
| Shorter descriptions edited into every tool                             | Core rewords its own tools in a hook   |

## Removed with MoEShift

Provider discovery and config reader, default model, autostart (LM Studio's too), thinking presets, the `moeshift`
request field and exact-substring edit constraint, and the documentation.

## Left out

Engine-independent, still in the `shiftcode-v0.3.0` tag, and not needed for this version's goals:

| Feature                         | Size                      | Reason                                                                                           |
| ------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------ |
| Egress ledger (`/egress`)       | ~2,500 lines, 8 conflicts | Touches request, MCP, server and TUI code. The local-only fallback covers the accidental case    |
| New-session and typing warm-ups | ~1,400 lines              | Core's prompt is short. Upstream's `warming` is the optional, engine-neutral version             |
| `claude_code` tool              | ~370 lines                | Upstream has a Claude Agent provider                                                             |
| Qwen Code tool names            | ~600 lines                | Common names from other harnesses are accepted for every model; nothing is renamed in the prompt |

## Moving to a new release

```sh
git fetch upstream tag vX.Y.Z
git switch -c shiftcode-X.Y.Z && git rebase --onto vX.Y.Z <previous upstream tag>
bun install && (cd packages/client && bun run generate)
bun run check
```

`README.md` is ShiftCode's; keep it. Regenerate the files under `packages/client` and `packages/cli-rs` instead of
merging them. Then check whether upstream now covers another patch above, and drop it.
