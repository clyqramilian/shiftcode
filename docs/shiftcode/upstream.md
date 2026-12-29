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

| Patch                                                                                 | Where                                                                                                                                             | Why upstream's hooks are not enough                                                                        |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Names, directories, logo, no self-update                                              | `product.ts` and its imports                                                                                                                      | Config and data paths are constants. Upstream's updater would install OpenCode over ShiftCode              |
| Core agent, titles, stuck check, argument names, edit feedback, local-server defaults | `plugin/shiftcode.ts`, `session/stuck.ts`, four lines in `plugin/internal.ts`                                                                     | None needed                                                                                                |
| MCP tools for Core                                                                    | `plugin/shiftcode-core.ts`; `tool/mcp.ts` lists its tools and reloads the agents, one rule in `session/context.ts`                                | Rules can't follow the MCP registry, and full access moves MCP tools into `execute`                        |
| Never pick a cloud model by itself                                                    | `util/local-server.ts`; one call each in `model.ts`, `model-resolver.ts`, `acp/catalog.ts`, TUI `context/local.tsx`                               | No hook decides the fallback model                                                                         |
| 12 KB tool output, short skill descriptions                                           | One constant each in `tool-output.ts`, `skill/instructions.ts`                                                                                    | `tool_output` has no default a plugin can set for shell                                                    |
| Cloud catalog off by default, loaded on first use                                     | `plugin/internal.ts`, `plugin/supervisor.ts`, `models-dev.ts`, `openai-subscription-models.ts`; hints in `runner/model.ts` and the connect dialog | Built-in plugins are all on unless config removes them, and removing this one still downloaded the catalog |
| Server timings and prompt progress                                                    | `ai/.../openai-chat.ts`, `ai/.../events.ts`, session schema, stream publisher, TUI                                                                | Unknown stream fields are dropped by the parser                                                            |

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

| Feature                         | Size                      | Reason                                                                                        |
| ------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------- |
| Egress ledger (`/egress`)       | ~2,500 lines, 8 conflicts | Touches request, MCP, server and TUI code. The local-only fallback covers the accidental case |
| New-session and typing warm-ups | ~1,400 lines              | Core's prompt is short. Upstream's `warming` is the optional, engine-neutral version          |
| `claude_code` tool              | ~370 lines                | Upstream has a Claude Agent provider                                                          |
| Qwen Code tool names            | ~600 lines                | Other harnesses' argument names are accepted for every model                                  |

## Moving to a new release

```sh
git fetch upstream tag vX.Y.Z
git switch -c shiftcode-X.Y.Z && git rebase --onto vX.Y.Z <previous upstream tag>
bun install && (cd packages/client && bun run generate)
bun run check
```

`README.md` is ShiftCode's; keep it. Regenerate the files under `packages/client` and `packages/cli-rs` instead of
merging them. Then check whether upstream now covers another patch above, and drop it.
