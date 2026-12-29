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

const load = Effect.fnUntraced(function* (channel: string, ...args: ReadonlyArray<unknown>) {
  const [documents, mcpLayer] =
    args.at(-1) !== undefined && !(args.at(-1) instanceof Document)
      ? [args.slice(0, -1) as ReadonlyArray<Document>, args.at(-1) as Layer.Layer<Mcp.Service>]
      : [args as ReadonlyArray<Document>, undefined]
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
  yield* ShiftCodePlugin.Core.effect(context).pipe(app(channel)) as Effect.Effect<void>
  yield* PlanPlugin.Plugin.effect(context)
  const config = Config.testLayer([...documents])
  yield* Effect.gen(function* () {
    yield* ConfigAgentPlugin.Plugin.effect(context)
    yield* ShiftCodePlugin.CoreScope.effect(context).pipe(app(channel)) as Effect.Effect<void, never, Config.Service>
  }).pipe(Effect.provide(mcpLayer ? (Layer.provideMerge(config, mcpLayer) as never) : config))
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

  it.effect("exposes permitted MCP tools from a global allow, and keeps denied ones hidden", () =>
    Effect.gen(function* () {
      const mcp = Layer.mock(Mcp.Service, {
        tools: () =>
          Effect.succeed([
            { server: "t3", name: "delegate_task" },
            { server: "t3", name: "secret" },
          ]) as never,
      })
      const { agents } = yield* load(
        "shiftcode",
        document({
          permissions: [
            { action: "*", resource: "*", effect: "allow" },
            { action: "t3_secret", resource: "*", effect: "deny" },
          ],
        }),
        mcp,
      )
      const core = yield* agents.get(ShiftCodePlugin.coreID)
      expect(denied(core, "t3_delegate_task")).toBe(false)
      expect(denied(core, "t3_secret")).toBe(true)
      expect(rest.filter((action) => !denied(core, action))).toEqual([])
    }),
  )

  it.effect("keeps a permitted MCP tool through the request hooks and drops a denied one", () =>
    Effect.gen(function* () {
      const { hooks } = yield* load(
        "shiftcode",
        document({
          agents: {
            core: {
              permissions: [
                { action: "t3_delegate_task", resource: "*", effect: "allow" },
                { action: "t3_secret", resource: "*", effect: "deny" },
              ],
            },
          },
        }),
      )
      const request: SessionHooks["context"] = {
        sessionID,
        agent: ShiftCodePlugin.coreID,
        model: Model.Ref.make({ providerID: Provider.ID.make("local"), id: Model.ID.make("m") }),
        system: [],
        messages: [],
        options: {},
        tools: {
          t3_delegate_task: {
            description: "delegate to a remote agent",
            input: { type: "object", properties: { task: { type: "string", description: "the task" } } },
          },
          t3_secret: { description: "denied", input: { type: "object" } },
        },
      }
      yield* hooks.get("context")!(request)
      expect(request.tools.t3_delegate_task).toBeDefined()
      expect(JSON.stringify(request.tools.t3_delegate_task?.input)).toContain("the task")
      expect(request.tools.t3_secret).toBeUndefined()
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
  const run = Effect.fnUntraced(function* (tool: string, input: unknown, after?: Partial<ToolHooks["execute.after"]>) {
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
      expect(input(yield* run("Bash", { cmd: "ls", timeout_ms: 5 }))).toEqual({ command: "ls", timeout: 5 })
      expect(input(yield* run("websearch", { query: "x" }))).toEqual({ query: "x" })
      expect(input(yield* run("edit", "not an object"))).toBe("not an object")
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
