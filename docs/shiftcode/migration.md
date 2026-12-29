# Migrating

## From ShiftCode 0.1–0.3

Your `shiftcode.json`, `.shiftcode/` directories and sessions keep their places and formats. **Back up the database
before the first start**: the new version migrates it, and 0.2 cannot open it afterwards.

```sh
shiftcode service stop
cp -R ~/.local/share/shiftcode ~/.local/share/shiftcode.backup
```

Stop the old background service as above even if you skip the backup: both versions use the same port. If you installed 0.2
with Homebrew, remove it (`brew uninstall shiftcode`), or your shell may keep finding it before the new one. That leaves
your config and sessions in place.

To try it first, build with another name (`script/shiftcode/build.sh shiftcode-next`), which has its own directories, and
copy only the config: `cp ~/.config/shiftcode/shiftcode.json ~/.config/shiftcode-next/`.

| Was                                                               | Now                                                                                                           |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| MoEShift models discovered from `~/.config/moeshift`              | Configure the server as a [provider](local-models.md). A `moeshift` provider you wrote yourself keeps working |
| First MoEShift model as the default                               | Your `model`, else the last one you used, else a model on this machine or network, else ShiftCode asks        |
| Thinking variants added to MoEShift models                        | Write them as `variants` on the model                                                                         |
| `autostart` in `cli.json`                                         | Ignored. Start servers yourself                                                                               |
| `warmup` in `cli.json`                                            | Ignored; see [cache warming](local-models.md#cache-warming)                                                   |
| `experimental.edit_constraint`                                    | Removed with the MoEShift request field it sent                                                               |
| `experimental.stuck` thresholds                                   | Fixed defaults. The Stuck check nudges the model, then has it stop and report                                 |
| `subagent` or `skill` allowed at the top level                    | Applies to Build and Plan. Core needs [its own rule](local-models.md#agents-and-tools)                        |
| Build without skills and subagents                                | Build is OpenCode's again, with both. Core is the lean agent and the default                                  |
| Cloud models listed from the start                                | [Off by default](local-models.md#memory-and-cloud-models). `"plugins": ["opencode.models.dev"]` turns them on |
| `claude_code` tool, `/egress` ledger, `experimental.tool_profile` | Not in this version; see [what was left out](upstream.md#left-out)                                            |

## From OpenCode

Copy `~/.config/opencode/opencode.json` to `~/.config/shiftcode/shiftcode.json`. If you use cloud models, add
`"plugins": ["opencode.models.dev"]` to it. Sessions are not shared, and project
settings are read from `.shiftcode/`, not `.opencode/`.
