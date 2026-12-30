import { describe, expect } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { App } from "@opencode/core/app"
import { Bus } from "@opencode/core/bus"
import { Config } from "@opencode/core/config"
import { ConfigAgentPlugin } from "@opencode/core/config/plugin/agent"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Permission } from "@opencode/core/permission"
import { AgentPlugin } from "@opencode/core/plugin/agent"
import { ShiftCodePlugin } from "@opencode/core/plugin/shiftcode"
import { PlanPlugin } from "@opencode/core/plugin/plan"
import { Provider } from "@opencode/core/provider"
import { Model } from "@opencode/core/model"
import { Session } from "@opencode/core/session"
import { SessionCompaction } from "@opencode/core/session/compaction"
import { McpTool } from "@opencode/core/tool/mcp"
import { EditTool } from "@opencode/core/tool/plugin/edit"
import { GlobTool } from "@opencode/core/tool/plugin/glob"
import { GrepTool } from "@opencode/core/tool/plugin/grep"
import { ReadTool } from "@opencode/core/tool/plugin/read"
import { ShellTool } from "@opencode/core/tool/plugin/shell"
import { WriteTool } from "@opencode/core/tool/plugin/write"
import { Mcp } from "@opencode/core/mcp/index"
import { SessionMessage } from "@opencode/core/session/message"
import type { ProviderEditor, ProviderRecord } from "@opencode/plugin/effect/provider"
import type { SessionHooks } from "@opencode/plugin/effect/session"
import type { ToolHooks } from "@opencode/plugin/effect/tool"
import { Document, Info } from "@opencode/schema/config"
import { Tool } from "@opencode/schema/tool"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Effect, Layer, Schema } from "effect"
import { testEffect } from "./lib/effect"
import { agentHost, host } from "./plugin/host"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Agent.node, Bus.node, FSUtil.node, Global.node])))
const decode = Schema.decodeUnknownSync(Info)
const app = (channel: string) => Effect.provideService(App.Service, App.make({ channel }))
const document = (info: unknown) => new Document({ type: "document", info: decode(info) })
const noHook = () => Effect.succeed({ dispose: Effect.void })
const sessionID = Session.ID.make("ses_shiftcode")

const load = (channel: string, ...documents: Document[]) => loadWith(() => [], channel, ...documents)

/** `tools` is read on every rebuild of the agents, as the MCP registry is. */
const loadWith = Effect.fnUntraced(function* (
  tools: () => ReadonlyArray<Pick<Mcp.Tool, "server" | "name">>,
  channel: string,
  ...documents: Document[]
) {
  const mcp = Effect.provide(Layer.mock(McpTool.Service, { registered: () => tools() as ReadonlyArray<Mcp.Tool> }))
  const agents = yield* Agent.Service
  const hooks = new Map<string, (event: SessionHooks["context"]) => Effect.Effect<void>>()
  const base = host({ agent: agentHost(agents) })
  const context = host({
    agent: agentHost(agents),
    tool: { ...base.tool, hook: noHook },
    session: {
      hook: (name, callback) => {
        hooks.set(name, callback as never)
        return noHook()
      },
    },
  })
  yield* AgentPlugin.Plugin.effect(context)
  yield* ShiftCodePlugin.Core.effect(context).pipe(app(channel), mcp) as Effect.Effect<void>
  yield* PlanPlugin.Plugin.effect(context)
  const config = Config.testLayer(documents)
  yield* Effect.gen(function* () {
    yield* ConfigAgentPlugin.Plugin.effect(context)
    yield* ShiftCodePlugin.CoreScope.effect(context).pipe(app(channel), mcp) as Effect.Effect<
      void,
      never,
      Config.Service
    >
  }).pipe(Effect.provide(config))
  return { agents, hooks }
})

const denied = (agent: Agent.Info | undefined, action: string) =>
  Permission.Policy.isActionDenied(Permission.Policy.fromRules(agent?.permissions ?? []), action)
const effect = (agent: Agent.Info | undefined, action: string, resource: string) =>
  Permission.evaluate(action, resource, agent?.permissions ?? []).effect
const six = ["read", "edit", "write", "shell", "grep", "glob"]
const rest = ["execute", "skill", "subagent", "question", "websearch", "webfetch", "opencode_worktree_create"]

describe("Core agent", () => {
  it.effect("is the default, has six tools, and keeps Build's checks on them", () =>
    Effect.gen(function* () {
      const { agents } = yield* load("shiftcode")
      expect((yield* agents.select(undefined)).id).toBe(ShiftCodePlugin.coreID)
      const core = yield* agents.get(ShiftCodePlugin.coreID)
      const build = yield* agents.get(Agent.defaultID)
      expect(six.filter((action) => denied(core, action))).toEqual([])
      expect(rest.filter((action) => !denied(core, action))).toEqual([])
      for (const [action, resource] of [
        ["read", ".env"],
        ["read", ".env.example"],
        ["read", "src/a.ts"],
        ["external_directory", "/outside/*"],
      ] as const)
        expect(effect(core, action, resource)).toBe(effect(build, action, resource))
      expect(rest.filter((action) => denied(build, action))).toEqual([])
    }),
  )

  it.effect("is absent outside ShiftCode builds", () =>
    Effect.gen(function* () {
      const { agents, hooks } = yield* load("latest")
      expect(yield* agents.get(ShiftCodePlugin.coreID)).toBeUndefined()
      expect((yield* agents.select(undefined)).id).toBe(Agent.defaultID)
      expect(hooks.size).toBe(0)
    }),
  )

  it.effect("applies global ask and deny rules, but does not grow from global allow rules", () =>
    Effect.gen(function* () {
      const { agents } = yield* load(
        "shiftcode",
        document({
          permissions: [
            { action: "*", resource: "*", effect: "allow" },
            { action: "subagent", resource: "*", effect: "allow" },
            { action: "shell", resource: "git push*", effect: "deny" },
            { action: "edit", resource: "*.lock", effect: "ask" },
          ],
        }),
      )
      const core = yield* agents.get(ShiftCodePlugin.coreID)
      expect(rest.filter((action) => !denied(core, action))).toEqual([])
      expect(effect(core, "shell", "git push origin")).toBe("deny")
      expect(effect(core, "edit", "bun.lock")).toBe("ask")
      expect(denied(yield* agents.get(Agent.defaultID), "subagent")).toBe(false)
    }),
  )

  it.effect("follows the MCP registry, and applies the rules that name its tools", () =>
    Effect.gen(function* () {
      const tool = (server: string, name: string) => ({ server: Mcp.ServerName.make(server), name })
      const rule = (action: string, effect: string) => ({ action, resource: "*", effect })
      const connected: ReturnType<typeof tool>[] = []
      const allowed = Effect.fnUntraced(function* (permissions: ReadonlyArray<ReturnType<typeof rule>>) {
        connected.length = 0
        const { agents } = yield* loadWith(() => connected, "shiftcode", document({ permissions }))
        // Servers connect after the plugins load.
        yield* agents.get(ShiftCodePlugin.coreID)
        connected.push(
          tool("github", "worktree_create"),
          tool("github", "secret"),
          tool("t3-code-0f3a", "delegate_task"),
          tool("t3-code-0f3a", "html_render"),
        )
        yield* agents.reload()
        const core = yield* agents.get(ShiftCodePlugin.coreID)
        expect(rest.filter((action) => !denied(core, action))).toEqual([])
        return connected.map((item) => McpTool.name(item.server, item.name)).filter((action) => !denied(core, action))
      }, Effect.scoped)
      const both = ["github_worktree_create", "github_secret"]
      const delegate = "t3-code-0f3a_delegate_task"

      expect(yield* allowed([])).toEqual([...both, delegate])
      expect(yield* allowed([rule("*", "allow"), rule("github_secret", "deny")])).toEqual([both[0], delegate])
      expect(yield* allowed([rule("github_*", "deny"), rule("*", "allow")])).toEqual([...both, delegate])
      expect(yield* allowed([rule("t3-code-*", "allow")])).toEqual([...both, delegate, "t3-code-0f3a_html_render"])
      // Also matches the built-in opencode_worktree_create, which stays out.
      expect(yield* allowed([rule("github_*", "deny"), rule("*_worktree_create", "allow")])).toEqual([
        both[0],
        delegate,
      ])
    }),
  )

  it.effect("gains a tool from its own rules, and gives way to a configured default agent", () =>
    Effect.gen(function* () {
      const { agents } = yield* load(
        "shiftcode",
        document({
          default_agent: "build",
          agents: { core: { permissions: [{ action: "execute", resource: "*", effect: "allow" }] } },
        }),
      )
      const core = yield* agents.get(ShiftCodePlugin.coreID)
      expect(denied(core, "execute")).toBe(false)
      expect(denied(core, "subagent")).toBe(true)
      expect((yield* agents.select(undefined)).id).toBe(Agent.defaultID)
    }),
  )

  it.effect("rewords its own tools the same way on every kind of request, and only for Core", () =>
    Effect.gen(function* () {
      const { hooks } = yield* load("shiftcode")
      const event = (agent: string): SessionHooks["context"] => ({
        sessionID,
        agent: Agent.ID.make(agent),
        model: Model.Ref.make({ providerID: Provider.ID.make("local"), id: Model.ID.make("m") }),
        system: [],
        messages: [],
        options: {},
        tools: {
          read: {
            description: "long",
            input: {
              type: "object",
              properties: {
                path: { type: "string", description: "long" },
                added: { type: "string", description: "new upstream" },
              },
              required: ["path"],
            },
          },
          opencode_worktree_create: { description: "asks for edit", input: { type: "object" } },
        },
      })
      const sent = yield* Effect.forEach(["context", "compaction", "generate"], (name) =>
        Effect.gen(function* () {
          const request = event("core")
          yield* hooks.get(name)!(request)
          return JSON.stringify(request.tools)
        }),
      )
      expect(new Set(sent).size).toBe(1)
      expect(sent[0]).not.toContain("worktree")
      expect(sent[0]).not.toContain("long")
      expect(sent[0]).toContain("new upstream")

      // As when the session itself allows every action.
      const open = event("core")
      const instructions = [
        { key: "core/environment", text: "the environment" },
        { key: "core/skill-guidance", text: "every skill" },
        { key: "core/codemode", text: "the catalog" },
      ]
      open.tools.skill = { description: "skill", input: { type: "object" } }
      open.system = [
        { type: "text", text: "prompt" },
        {
          type: "text",
          text: instructions.map((item) => item.text).join("\n\n"),
          metadata: { experimental: { instructions } },
        },
      ]
      yield* hooks.get("context")!(open)
      expect(open.tools.skill).toBeUndefined()
      expect(open.system.map((part) => part.text)).toEqual(["prompt", "the environment"])

      const build = event("build")
      yield* hooks.get("context")!(build)
      expect(build.tools).toEqual(event("build").tools)
    }),
  )
})

describe("tool calls", () => {
  const registered: Record<string, unknown> = {
    read: ReadTool.Input,
    edit: EditTool.Input,
    write: WriteTool.Input,
    // The real one has another field next to these.
    shell: Schema.Struct({ ...ShellTool.Input.fields, persistent: Schema.optionalKey(Schema.Boolean) }),
    grep: GrepTool.Input,
    glob: GlobTool.Input,
    github_Search: {},
    terminal: {},
  }
  const run = Effect.fnUntraced(function* (
    tool: string,
    input: unknown,
    after?: Partial<ToolHooks["execute.after"]>,
    tools = registered,
  ) {
    const event = {
      tool,
      codemode: false,
      input,
      sessionID,
      agent: ShiftCodePlugin.coreID,
      messageID: SessionMessage.ID.make("msg_1"),
      id: Tool.CallID.make("call_1"),
    }
    const events = { "execute.before": event, "execute.after": { ...event, ...after } } as unknown as ToolHooks
    const base = host()
    yield* ShiftCodePlugin.Tools.effect(
      host({
        tool: {
          ...base.tool,
          list: () =>
            Effect.succeed(
              Object.entries(tools).map(([id, input]) => ({ id, name: id, description: id, input }) as never),
            ),
          hook: (name, callback) => callback(events[name]).pipe(Effect.orDie, Effect.as({ dispose: Effect.void })),
        },
      }),
    ).pipe(app("shiftcode")) as Effect.Effect<void>
    return events
  })

  it.effect("accept other harnesses' argument names without overriding the real ones", () =>
    Effect.gen(function* () {
      const input = (events: ToolHooks) => events["execute.before"].input
      expect(
        input(yield* run("edit", { file_path: "a", old_string: "x", new_string: "y", replace_all: true })),
      ).toEqual({
        path: "a",
        oldString: "x",
        newString: "y",
        replaceAll: true,
      })
      expect(input(yield* run("read", { path: "a", file_path: "b" }))).toEqual({ path: "a" })
      expect(input(yield* run("read", { filepath: "a", start_line: "5", end_line: 9 }))).toEqual({
        path: "a",
        offset: "5",
        limit: 5,
      })
      expect(input(yield* run("read", { target_file: "a", end_line: 9, limit: 3 }))).toEqual({
        path: "a",
        end_line: 9,
        limit: 3,
      })
      expect(input(yield* run("write", { path: "a.json", content: { b: [1] } }))).toEqual({
        path: "a.json",
        content: '{\n  "b": [\n    1\n  ]\n}\n',
      })
      expect(input(yield* run("write", { path: "a.ts", content: { b: 1 } }))).toEqual({
        path: "a.ts",
        content: { b: 1 },
      })
      expect(input(yield* run("websearch", { query: "x" }))).toEqual({ query: "x" })
      expect(input(yield* run("edit", "not an object"))).toBe("not an object")
    }),
  )

  it.effect("read a shell timeout that can only be seconds as seconds", () =>
    Effect.gen(function* () {
      const timeout = Effect.fnUntraced(function* (input: Record<string, unknown>) {
        const events = yield* run("shell", { command: "ls", ...input })
        return (events["execute.before"].input as { timeout?: unknown }).timeout
      })
      expect(yield* timeout({ timeout: 60 })).toBe(60_000)
      expect(yield* timeout({ timeout: "300" })).toBe(300_000)
      expect(yield* timeout({ timeout: 120 })).toBe(120_000)
      expect(yield* timeout({ timeout: 500 })).toBe(500)
      expect(yield* timeout({ timeout: 1_000 })).toBe(1_000)
      expect(yield* timeout({ timeout: 0 })).toBe(0)
      expect(yield* timeout({ timeout_ms: 500 })).toBe(500)
      expect(yield* timeout({})).toBeUndefined()
    }),
  )

  it.effect("take a grep without a limit as one with the default", () =>
    Effect.gen(function* () {
      const input = (events: ToolHooks) => events["execute.before"].input
      expect(input(yield* run("Grep", { pattern: "a", head_limit: 0 }))).toEqual({ pattern: "a" })
      expect(input(yield* run("Grep", { pattern: "a", head_limit: 5 }))).toEqual({ pattern: "a", limit: 5 })
    }),
  )

  it.effect("leave the input of a tool that replaces a built-in one alone", () =>
    Effect.gen(function* () {
      const custom = Schema.Struct({
        cmd: Schema.String,
        timeout: Schema.Number,
        command: Schema.optional(Schema.String),
      })
      for (const name of ["shell", "Shell", "bash"]) {
        const events = yield* run(name, { cmd: "ls", timeout: 5 }, undefined, { ...registered, shell: custom })
        expect(events["execute.before"].tool).toBe("shell")
        expect(events["execute.before"].input).toEqual({ cmd: "ls", timeout: 5 })
      }
    }),
  )

  it.effect("accept other harnesses' tool names for a registered tool", () =>
    Effect.gen(function* () {
      const call = (events: ToolHooks) => [events["execute.before"].tool, events["execute.before"].input]
      for (const [name, sent, tool, input] of [
        ["Read", { file_path: "a" }, "read", { path: "a" }],
        ["read_file", { target_file: "a" }, "read", { path: "a" }],
        ["ls", {}, "read", { path: "." }],
        ["list_directory", { dir_path: "src" }, "read", { path: "src" }],
        ["write_file", { file_path: "a", content: "b" }, "write", { path: "a", content: "b" }],
        [
          "Edit",
          { file_path: "a", old_string: "b", new_string: "c" },
          "edit",
          { path: "a", oldString: "b", newString: "c" },
        ],
        [
          "str_replace",
          { path: "a", old_str: "b", new_str: "c" },
          "edit",
          { path: "a", oldString: "b", newString: "c" },
        ],
        ["run_shell_command", { command: "ls", directory: "src" }, "shell", { command: "ls", workdir: "src" }],
        ["Bash", { command: "ls", run_in_background: true }, "shell", { command: "ls", background: true }],
        ["search_file_content", { pattern: "a", dir_path: "src" }, "grep", { pattern: "a", path: "src" }],
        ["GitHub_search", { query: "a" }, "github_Search", { query: "a" }],
        // A registered tool keeps its own name and arguments, and a name nobody has is left for the error.
        ["terminal", { cmd: "ls" }, "terminal", { cmd: "ls" }],
        ["multi_edit", { file_path: "a" }, "multi_edit", { file_path: "a" }],
        ["constructor", { file_path: "a" }, "constructor", { file_path: "a" }],
      ] as const)
        expect(call(yield* run(name, sent)), name).toEqual([tool, input])
    }),
  )

  it.effect("answer an edit with the lines it changed, cut when long", () =>
    Effect.gen(function* () {
      const edited = (patch: string) =>
        run("edit", {}, {
          status: "completed",
          result: { output: "Edited a.ts", content: "Edited a.ts", metadata: { files: [{ patch }] } },
        } as never)
      const text = (events: ToolHooks) =>
        JSON.stringify((events["execute.after"] as { result?: Tool.Result }).result?.content)
      const short = text(yield* edited("Index: a.ts\n=====\n--- a.ts\n+++ a.ts\n@@ -1 +1 @@\n-old\n+new\n"))
      expect(short).toContain("Edited a.ts")
      expect(short).toContain("@@ -1 +1 @@\\n-old\\n+new")
      expect(short).not.toContain("Index:")
      const long = text(yield* edited(`@@ -1 +1 @@\n${"+line\n".repeat(2_000)}`))
      expect(long.length).toBeLessThan(5_000)
      expect(long).toContain("diff cut")
    }),
  )
})

describe("session titles", () => {
  const compaction = Layer.mock(SessionCompaction.Service, {
    transform: () => Effect.succeed({ dispose: Effect.void }),
  })

  const title = Effect.fnUntraced(function* (input: { title?: string; configured?: string; text?: string }) {
    const event: SessionHooks["title"] = {
      sessionID,
      model: Model.Ref.make({ providerID: Provider.ID.make("local"), id: Model.ID.make("big") }),
      system: [],
      messages: [],
      options: {},
    }
    const created = 1_700_000_000_000
    const base = host()
    yield* ShiftCodePlugin.Quiet.effect(
      host({
        agent: {
          ...base.agent,
          get: () =>
            Effect.succeed({
              data: {
                model: input.configured
                  ? { providerID: Provider.ID.make("local"), id: Model.ID.make(input.configured) }
                  : undefined,
              },
            } as never),
        },
        session: {
          get: () => Effect.succeed({ title: input.title, time: { created: new Date(created) } } as never),
          context: () => Effect.succeed([{ type: "user", text: input.text ?? "fix the parser" }] as never),
          hook: (name, callback) =>
            (name === "title" ? callback(event as never) : Effect.void).pipe(
              Effect.as({ dispose: Effect.void }),
            ) as never,
        },
      }),
    ).pipe(app("shiftcode"), Effect.provide(compaction)) as Effect.Effect<void>
    return event.result
  })

  it.effect("come from the first message without a model request", () =>
    Effect.gen(function* () {
      expect(yield* title({})).toBe("Fix the parser")
    }),
  )

  it.effect("come from a model only when one is configured for them", () =>
    Effect.gen(function* () {
      expect(yield* title({ configured: "big" })).toBeUndefined()
      // The configured title model failed and OpenCode is retrying with the session's own model.
      expect(yield* title({ configured: "small" })).toBe("Fix the parser")
    }),
  )

  it.effect("are cut at a word", () =>
    Effect.sync(() => {
      expect(ShiftCodePlugin.localTitle("\n\n  add   retries to the uploader\nmore detail")).toBe(
        "Add retries to the uploader",
      )
      const long = ShiftCodePlugin.localTitle(
        "rename the configuration loader so that it no longer reads the legacy file, please",
      )
      expect(long).toBe("Rename the configuration loader so that it no longer reads…")
    }),
  )
})

describe("local servers", () => {
  const defaults = Effect.fnUntraced(function* (settings: Record<string, unknown>, more: Partial<Provider.Info> = {}) {
    const provider: Provider.Info = {
      ...Provider.Info.empty(Provider.ID.make("p")),
      package: "@opencode/ai/providers/openai-compatible",
      settings,
      ...more,
    }
    const record: ProviderRecord = { provider, models: new Map() }
    const draft = structuredClone(provider) as never
    const editor = {
      list: () => [record],
      update: (_id: string, update: (value: never) => void) => update(draft),
    } as unknown as ProviderEditor
    const base = host()
    yield* ShiftCodePlugin.LocalServers.effect(
      host({ provider: { ...base.provider, transform: (callback) => (callback(editor), noHook()) } }),
    ).pipe(app("shiftcode")) as Effect.Effect<void>
    return draft as Provider.Info
  })

  it.effect("wait for long prompts and ask for progress, on any engine", () =>
    Effect.gen(function* () {
      for (const baseURL of [
        "http://127.0.0.1:8000/v1",
        "http://localhost:1234/v1",
        "http://192.168.1.4:11434/v1",
        "http://100.70.1.2:8080/v1",
      ]) {
        const provider = yield* defaults({ baseURL })
        expect(provider.settings).toEqual({ baseURL, headerTimeout: false })
        expect(provider.body).toEqual({ return_progress: true })
      }
    }),
  )

  it.effect("leave cloud providers alone", () =>
    Effect.gen(function* () {
      const provider = yield* defaults({ baseURL: "https://api.example.com/v1" })
      expect(provider.settings).toEqual({ baseURL: "https://api.example.com/v1" })
      expect(provider.body).toBeUndefined()
    }),
  )

  it.effect("keep what the user configured, and leave the field out when it is off", () =>
    Effect.gen(function* () {
      const provider = yield* defaults({
        baseURL: "http://localhost:8000/v1",
        headerTimeout: 5_000,
        return_progress: false,
      })
      expect(provider.settings).toEqual({ baseURL: "http://localhost:8000/v1", headerTimeout: 5_000 })
      expect(provider.body).toEqual({})
    }),
  )
})
