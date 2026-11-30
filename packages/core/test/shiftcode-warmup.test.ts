// shiftcode: the prompt warm-up must send exactly the prefix the first request of a new Session starts with. These
// tests run the real Session, context, plugin hooks and request code in a release build and compare the compiled
// request bodies, so any drift between the warm-up and the first step fails here.
import { describe, expect } from "bun:test"
import path from "path"
import { LanguageModel, type LLMRequest } from "@opencode/ai/effect"
import { OpenAIChat } from "@opencode/ai/protocols/openai-chat"
import { TestLLM, compileRequest } from "@opencode/ai/testing"
import { Agent } from "@opencode/core/agent"
import { App } from "@opencode/core/app"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNodePlatform } from "@opencode/core/effect/app-node-platform"
import { Watcher } from "@opencode/core/filesystem/watcher"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Model } from "@opencode/core/model"
import { Provider } from "@opencode/core/provider"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { SessionWarmup } from "@opencode/core/session/warmup"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { Effect, Layer, Schedule } from "effect"
import { tempGlobalLayer } from "./fixture/global"
import { initRepo } from "./fixture/git"
import { offlineModels } from "./fixture/models"
import { tmpdirScoped } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"

const local = LanguageModel.make({
  id: "local",
  provider: "moeshift",
  route: OpenAIChat.route.with({ endpoint: { baseURL: "http://127.0.0.1:8080/v1" } }),
})
const remote = LanguageModel.make({ id: "remote", provider: "moeshift", route: OpenAIChat.route })

const llmLayer = TestLLM.testLayer({ fallback: TestLLM.text("Done", "done") })
const it = testEffect(
  Layer.merge(
    llmLayer,
    AppNodeBuilder.build(LayerNode.group([Session.node, LocationServiceMap.node]), [
      Global.node.replace(tempGlobalLayer),
      offlineModels,
      Watcher.node.replace(Watcher.configured({ enabled: false })),
      LayerNodePlatform.llmClient.replace(llmLayer),
      // A shiftcode release build.
      App.node.replace(App.configured({ channel: "shiftcode" })),
      SessionRunnerModel.node.replace(
        Layer.succeed(SessionRunnerModel.Service, {
          select: (session) => Effect.fail(new SessionRunnerModel.ModelNotSelectedError({ sessionID: session.id })),
          resolve: (session) =>
            Effect.succeed(
              SessionRunnerModel.resolved(session.model?.id === "remote" ? remote : local, {
                capabilities: { tools: true, input: ["text"], output: ["text"] },
                cost: [],
                limit: { context: 65_536, output: 8_192 },
              }),
            ),
        }),
      ),
    ]),
  ),
)

const ref = (id: string) => Model.Ref.make({ id: Model.ID.make(id), providerID: Provider.ID.make("moeshift") })

const project = Effect.gen(function* () {
  const tmp = yield* tmpdirScoped()
  yield* Effect.promise(() => initRepo(tmp.path))
  yield* Effect.promise(() => Bun.write(path.join(tmp.path, "AGENTS.md"), "Use tabs.\n"))
  return { directory: AbsolutePath.make(tmp.path) }
})

const body = (request: LLMRequest) =>
  compileRequest(request).pipe(Effect.map((compiled) => compiled.body as Record<string, unknown>))

describe("prompt warm-up", () => {
  it.live("sends the first request's system prompt and tools, with a placeholder message and one output token", () =>
    Effect.gen(function* () {
      const llm = yield* TestLLM.Test
      const sessions = yield* Session.Service
      const location = yield* project
      const agent = Agent.ID.make("build")

      expect(yield* sessions.warmup({ location, agent, model: ref("local") })).toEqual({ started: true })
      yield* llm.wait(1)
      // It stands in for a Session but stores none.
      expect((yield* sessions.list()).data).toHaveLength(0)

      const session = yield* sessions.create({ location, agent, model: ref("local") })
      yield* sessions.prompt({ sessionID: session.id, text: "Read a.txt and tell me what it says" })
      yield* sessions.wait(session.id)

      const requests = yield* llm.requests()
      const warmup = yield* body(requests[0]!)
      const first = yield* body(requests[1]!)
      const messages = (value: Record<string, unknown>) => value.messages as Array<{ role: string; content: unknown }>

      // The prefix: system prompt and tool definitions, byte for byte.
      expect(JSON.stringify(warmup.tools)).toBe(JSON.stringify(first.tools))
      expect(JSON.stringify(messages(warmup).slice(0, -1))).toBe(JSON.stringify(messages(first).slice(0, -1)))
      expect(messages(warmup).slice(0, -1).length).toBeGreaterThan(0)
      expect(JSON.stringify(first.tools).length).toBeGreaterThan(1_000)
      // Only the user message and the output cap differ.
      expect(messages(warmup).at(-1)).toEqual({ role: "user", content: SessionWarmup.PROMPT })
      expect(messages(first).at(-1)?.role).toBe("user")
      expect(JSON.stringify(messages(first).at(-1)?.content)).toContain("Read a.txt and tell me what it says")
      const rest = (value: Record<string, unknown>) =>
        Object.fromEntries(
          Object.entries(value).filter(([key]) => !["messages", "max_tokens", "max_completion_tokens"].includes(key)),
        )
      expect(rest(warmup)).toEqual(rest(first))
      expect(warmup.max_tokens ?? warmup.max_completion_tokens).toBe(1)
      expect(first.max_tokens ?? first.max_completion_tokens).toBeGreaterThan(1)

      // The warm-up recorded nothing on the Session that followed it.
      expect((yield* sessions.list()).data).toHaveLength(1)
      expect((yield* sessions.get(session.id)).tokens.input).toBe(0)
    }),
  )

  it.live("sends nothing when the model is not served from this machine", () =>
    Effect.gen(function* () {
      const llm = yield* TestLLM.Test
      const sessions = yield* Session.Service
      const location = yield* project
      const input = { location, agent: Agent.ID.make("build"), model: ref("remote") }

      expect(yield* sessions.warmup(input)).toEqual({ started: true })
      // Only one warm-up runs at a time, so the next one starts once the first has finished.
      yield* sessions
        .warmup(input)
        .pipe(Effect.repeat({ until: (result) => result.started, schedule: Schedule.spaced("20 millis") }))
      expect(yield* llm.requests()).toHaveLength(0)
      expect((yield* sessions.list()).data).toHaveLength(0)
    }),
  )

  it.effect("treats only loopback hosts as local", () =>
    Effect.sync(() => {
      expect(SessionWarmup.isLoopback("http://127.0.0.1:8080/v1")).toBe(true)
      expect(SessionWarmup.isLoopback("http://localhost:8080/v1")).toBe(true)
      expect(SessionWarmup.isLoopback("http://[::1]:8080/v1")).toBe(true)
      expect(SessionWarmup.isLoopback("http://192.168.1.10:8080/v1")).toBe(false)
      expect(SessionWarmup.isLoopback("https://opencode.ai/zen/v1")).toBe(false)
      expect(SessionWarmup.isLoopback("")).toBe(false)
    }),
  )
})
