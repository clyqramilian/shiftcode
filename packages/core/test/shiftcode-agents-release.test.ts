import { describe, expect } from "bun:test"
import { Effect, Schema } from "effect"
import { Agent } from "@opencode/core/agent"
import { Bus } from "@opencode/core/bus"
import { Config } from "@opencode/core/config"
import { ConfigAgentPlugin } from "@opencode/core/config/plugin/agent"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Permission } from "@opencode/core/permission"
import { AgentPlugin } from "@opencode/core/plugin/agent"
import { PlanPlugin } from "@opencode/core/plugin/plan"
import { Document, Info } from "@opencode/schema/config"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { testEffect } from "./lib/effect"
import { agentHost, host } from "./plugin/host"

// shiftcode release builds (channel `shiftcode`) give every built-in agent the same lean deny rules.
const it = testEffect(AppNodeBuilder.build(LayerNode.group([Agent.node, Bus.node, FSUtil.node, Global.node])))
const release = { name: "shiftcode", version: "test", channel: "shiftcode" }
const decode = Schema.decodeUnknownSync(Info)

const load = Effect.fnUntraced(function* (channel: string, entries: Document[] = []) {
  const agents = yield* Agent.Service
  const context = host({
    agent: agentHost(agents),
    app: { ...release, channel },
    tool: {
      transform: () => Effect.die("unused tool.transform"),
      reload: () => Effect.die("unused tool.reload"),
      list: () => Effect.die("unused tool.list"),
      hook: () => Effect.succeed({ dispose: Effect.void }),
    },
  })
  yield* AgentPlugin.Plugin.effect(context)
  yield* PlanPlugin.Plugin.effect(context)
  yield* ConfigAgentPlugin.Plugin.effect(context).pipe(Effect.provide(Config.testLayer(entries)))
  return agents
})

const denied = (agent: Agent.Info | undefined, action: string) =>
  Permission.Policy.isActionDenied(Permission.Policy.fromRules(agent?.permissions ?? []), action)

// Tools whose presence differs between agents would change the tool list on every switch.
const actions = ["skill", "generate_image", "generate_video", "subagent", "execute", "question", "claude_code"]

describe("shiftcode release agents", () => {
  it.effect("give Build and Plan the same tool list, without skills, media generation or subagents", () =>
    Effect.gen(function* () {
      const agents = yield* load("shiftcode")
      const build = yield* agents.get(Agent.defaultID)
      const plan = yield* agents.get(Agent.ID.make("plan"))
      expect(actions.map((action) => denied(plan, action))).toEqual(actions.map((action) => denied(build, action)))
      for (const id of ["build", "plan", "general", "explore", "compaction"]) {
        const agent = yield* agents.get(Agent.ID.make(id))
        for (const action of ["skill", "generate_image", "generate_video", "subagent"])
          expect(denied(agent, action)).toBe(true)
      }
      expect(denied(build, "claude_code")).toBe(false)
      expect(denied(build, "execute")).toBe(false)
    }),
  )

  it.effect("let a config allow rule bring a tool back for every agent", () =>
    Effect.gen(function* () {
      const agents = yield* load("shiftcode", [
        new Document({
          type: "document",
          info: decode({
            permissions: [
              { action: "subagent", resource: "*", effect: "allow" },
              { action: "skill", resource: "*", effect: "allow" },
            ],
          }),
        }),
      ])
      for (const id of ["build", "plan", "core"]) {
        const agent = yield* agents.get(Agent.ID.make(id))
        expect(denied(agent, "subagent")).toBe(false)
        expect(denied(agent, "skill")).toBe(false)
        expect(denied(agent, "generate_image")).toBe(true)
      }
    }),
  )

  it.effect("add a Core agent with only the file and shell tools and no Code Mode", () =>
    Effect.gen(function* () {
      const agents = yield* load("shiftcode")
      const core = yield* agents.get(Agent.ID.make("core"))
      expect(core?.mode).toBe("primary")
      for (const action of ["read", "edit", "write", "shell", "grep", "glob"]) expect(denied(core, action)).toBe(false)
      for (const action of [...actions, "webfetch", "websearch", "todo", "opencode_session_move"])
        expect(denied(core, action)).toBe(true)
      expect(Permission.evaluate("read", ".env", core?.permissions ?? []).effect).toBe("ask")
      expect(Permission.evaluate("external_directory", "/outside/*", core?.permissions ?? []).effect).toBe("allow")
    }),
  )

  it.effect("keep subagents outside release builds", () =>
    Effect.gen(function* () {
      const agents = yield* load("dev")
      expect(denied(yield* agents.get(Agent.defaultID), "subagent")).toBe(false)
      expect(denied(yield* agents.get(Agent.ID.make("plan")), "subagent")).toBe(false)
      expect(denied(yield* agents.get(Agent.ID.make("plan")), "skill")).toBe(true)
      expect(yield* agents.get(Agent.ID.make("core"))).toBeUndefined()
    }),
  )
})
