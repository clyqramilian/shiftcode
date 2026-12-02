import { expect } from "bun:test"
import { LLMClient, LLMEvent, LanguageModel, ToolDefinition, type LLMRequest } from "@opencode/ai/effect"
import { OpenAIChat } from "@opencode/ai/protocols"
import { Agent } from "@opencode/core/agent"
import { App } from "@opencode/core/app"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { llmClient } from "@opencode/core/effect/app-node-platform"
import { Instructions } from "@opencode/core/instructions/index"
import { Job } from "@opencode/core/job"
import { Location } from "@opencode/core/location"
import { Model } from "@opencode/core/model"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { Project } from "@opencode/core/project"
import { ProjectTable } from "@opencode/core/project/sql"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionCompaction } from "@opencode/core/session/compaction"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionModelRequest } from "@opencode/core/session/model-request"
import { SessionProjector } from "@opencode/core/session/projector"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { SessionTable } from "@opencode/core/session/sql"
import { SessionStore } from "@opencode/core/session/store"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { DateTime, Effect, Layer, Schema, Stream } from "effect"
import { testEffect } from "./lib/effect"

// shiftcode: which model writes a compaction summary, and that the session's own model gets the session's request.

let requests: LLMRequest[] = []
let resolutions: Model.Ref[] = []
let freeLookups: Array<{ readonly minContext?: number } | undefined> = []
let freeModel: Model.Info | undefined

const limit = { context: 200_000, output: 32_000 }
const resolve = (id: string, provider: string) =>
  SessionRunnerModel.resolved(LanguageModel.make({ id, provider, route: OpenAIChat.route }), {
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    cost: [],
    limit,
  })
const local = resolve("qwen-local", "moeshift")

const client = Layer.mock(LLMClient.Service)({
  stream: (request: LLMRequest) => {
    requests.push(request)
    return Stream.make(
      LLMEvent.textDelta({ id: "summary", text: "## Objective\n- summary" }),
      LLMEvent.finish({ reason: { normalized: "stop" } }),
    )
  },
  generate: () => Effect.die("unused"),
})
const models = Layer.mock(SessionRunnerModel.Service)({
  resolve: (session) => {
    if (session.model) resolutions.push(session.model)
    return Effect.succeed(resolve(session.model!.id, session.model!.providerID))
  },
})
const catalog = Layer.mock(Model.Service, {
  free: (input) => {
    freeLookups.push(input)
    return Effect.succeed(freeModel)
  },
  available: () => Effect.succeed([]),
})

const build = (channel: string) =>
  testEffect(
    AppNodeBuilder.build(
      LayerNode.group([
        Database.node,
        Bus.node,
        Job.node,
        Agent.node,
        SessionProjector.node,
        SessionStore.node,
        SessionCompaction.node,
        SessionModelRequest.node,
        PluginHooks.node,
      ]),
      [
        llmClient.replace(client),
        Model.node.replace(catalog),
        SessionRunnerModel.node.replace(models),
        Location.node.replace(Location.boundNode({ directory: AbsolutePath.make("/project") })),
        App.node.replace(App.configured({ channel })),
      ],
    ),
  )
const release = build("shiftcode")
const dev = build("dev")

const user = (text: string) =>
  SessionMessage.User.make({
    id: SessionMessage.ID.create(),
    type: "user",
    text,
    time: { created: DateTime.makeUnsafe(0) },
  })
const answer = (text: string, input: number) =>
  Schema.decodeUnknownSync(SessionMessage.Assistant)({
    id: SessionMessage.ID.create(),
    type: "assistant",
    agent: Agent.defaultID,
    model: { id: local.ref.id, providerID: local.ref.providerID },
    content: [{ type: "text", text }],
    tokens: { input, output: 100, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 0, completed: 1 },
  })

/** A session on the local model with one tool, whose compaction agent names `model` (or none). */
const fixture = Effect.fnUntraced(function* (
  model?: string,
  messages = [user("Fix the parser"), answer("Done.", 1_000)],
) {
  requests = []
  resolutions = []
  freeLookups = []
  freeModel = undefined
  const agents = yield* Agent.Service
  yield* agents.transform((editor) =>
    editor.update(Agent.ID.make("compaction"), (agent) => {
      if (model) agent.model = Model.Ref.parse(model)
    }),
  )
  const db = (yield* Database.Service).db
  const id = Session.ID.create()
  yield* db
    .insert(ProjectTable)
    .values({ id: Project.ID.global, worktree: AbsolutePath.make("/project"), sandboxes: [] })
    .onConflictDoNothing()
    .run()
    .pipe(Effect.orDie)
  yield* db
    .insert(SessionTable)
    .values({ id, project_id: Project.ID.global, slug: id, directory: "/project", title: id, version: "test" })
    .run()
    .pipe(Effect.orDie)
  const session = (yield* (yield* SessionStore.Service).get(id))!
  const context = {
    session,
    messages,
    model: local,
    agent: { id: Agent.defaultID, info: Agent.Info.default(Agent.defaultID) },
    initial: [{ key: Instructions.Key.make("test/session"), text: "Session instructions" }],
    tools: {
      definitions: [ToolDefinition.make({ name: "read", description: "Read files", inputSchema: { type: "object" } })],
      execute: () => Effect.die("Compaction must not execute tools"),
    },
  }
  const compaction = yield* SessionCompaction.Service
  return {
    context,
    compaction,
    run: () => compaction.compact({ reason: "manual", context, inputID: SessionMessage.ID.create() }),
  }
})

for (const [name, it] of [
  ["release", release],
  ["dev", dev],
] as const) {
  it.effect(`${name} builds summarize with the session's model by default, extending the session's request`, () =>
    Effect.gen(function* () {
      const test = yield* fixture()
      const builder = yield* SessionModelRequest.Service
      const normal = yield* builder.primary({
        ...test.context,
        agent: test.context.agent.id,
        ...SessionModelRequest.baseTranscript({ ...test.context, agent: test.context.agent.info }),
      })

      expect(yield* test.run()).toEqual({ status: "completed" })
      expect(freeLookups).toEqual([])
      expect(resolutions).toEqual([])
      expect(requests).toHaveLength(1)
      const [sent] = requests
      expect(String(sent.model.id)).toBe("qwen-local")
      // Byte for byte what the session sends, plus one user message: the server's prefix cache covers all of it.
      expect(JSON.stringify(sent.system)).toBe(JSON.stringify(normal.request.system))
      expect(JSON.stringify(sent.tools)).toBe(JSON.stringify(normal.request.tools))
      expect(sent.tools.map((tool) => tool.name)).toEqual(["read"])
      expect(JSON.stringify(sent.messages.slice(0, -1))).toBe(JSON.stringify(normal.request.messages))
      // Dev builds turn the `compaction_jobs` flag on, which words the prompt slightly differently.
      expect(sent.messages.at(-1)?.role).toBe("user")
      expect(JSON.stringify(sent.messages.at(-1))).toContain("Do not continue the task or call tools.")
      expect(sent.promptCacheKey).toBe(normal.request.promptCacheKey)
      expect(sent.toolChoice).toBe(normal.request.toolChoice)
    }),
  )

  it.effect(`${name} builds use the free OpenCode model only when opencode/free is named`, () =>
    Effect.gen(function* () {
      const test = yield* fixture("opencode/free")
      freeModel = { providerID: "opencode", id: "big-pickle" } as Model.Info

      expect(yield* test.run()).toEqual({ status: "completed" })
      // Its window must hold the whole session.
      expect(freeLookups).toEqual([{ minContext: limit.context }])
      expect(resolutions).toEqual([Model.Ref.parse("opencode/big-pickle")])
      expect(requests.map((request) => String(request.model.id))).toEqual(["big-pickle"])
    }),
  )
}

release.effect("opting in to a free model that is unavailable keeps the summary on the session's model", () =>
  Effect.gen(function* () {
    const test = yield* fixture("opencode/free")

    expect(yield* test.run()).toEqual({ status: "completed" })
    expect(freeLookups).toHaveLength(1)
    expect(resolutions).toEqual([])
    expect(requests.map((request) => String(request.model.id))).toEqual(["qwen-local"])
  }),
)

release.effect("another named model writes the summary", () =>
  Effect.gen(function* () {
    const test = yield* fixture("lmstudio/qwen-small")

    expect(yield* test.run()).toEqual({ status: "completed" })
    expect(freeLookups).toEqual([])
    expect(requests.map((request) => String(request.model.id))).toEqual(["qwen-small"])
  }),
)

release.effect("naming the session's own model writes no background summary and keeps the session's request", () =>
  Effect.gen(function* () {
    // A 200k window compacts at 170k; at 160k measured, a background summary would start.
    const test = yield* fixture("moeshift/qwen-local", [
      user("First question"),
      answer("First answer", 80_000),
      user("Second question"),
      answer("Second answer", 160_000),
    ])

    yield* test.compaction.precompute(Effect.succeed(test.context))
    expect(requests).toEqual([])
    expect(resolutions).toEqual([])

    expect(yield* test.run()).toEqual({ status: "completed" })
    expect(requests).toHaveLength(1)
    // The whole conversation, the latest answer included: not a summary written ahead of it.
    expect(JSON.stringify(requests[0].messages)).toContain("Second answer")
  }),
)

dev.effect("dev builds keep writing background summaries on the session's model", () =>
  Effect.gen(function* () {
    const test = yield* fixture(undefined, [
      user("First question"),
      answer("First answer", 80_000),
      user("Second question"),
      answer("Second answer", 160_000),
    ])

    yield* test.compaction.precompute(Effect.succeed(test.context))
    expect(yield* test.run()).toEqual({ status: "completed" })
    expect(requests).toHaveLength(1)
    expect(JSON.stringify(requests[0].messages)).not.toContain("Second answer")
  }),
)
