import { TestAI } from "../../ai/test/lib/testing"
import { expect } from "bun:test"
import { aiClient } from "@opencode/core/effect/app-node-platform"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Mcp } from "@opencode/core/mcp/index"
import { Plugin } from "@opencode/core/plugin"
import { Session } from "@opencode/core/session"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { Location } from "@opencode/schema/location"
import type { Permission } from "@opencode/schema/permission"
import { AbsolutePath } from "@opencode/schema/schema"
import { Global } from "@opencode/util/global"
import { Context, Effect, Layer } from "effect"
import { HttpServer } from "effect/http"
import { OpenAIChat } from "../../ai/src/protocols/openai-chat"
import { TestLLM } from "../../ai/test/lib/testing"
import { languageModel } from "../../ai/test/lib/model"
import { tempGlobalLayer } from "../../core/test/fixture/global"
import { echoMcpHandler } from "../../core/test/fixture/mcp-echo"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { createEmbeddedRoutes } from "../src/routes"

const core = ["edit", "glob", "grep", "read", "shell", "write"]
const mine = "t3-code-0123456789abcdef"
const other = "t3-code-fedcba9876543210"
const rule = (action: string, effect: Permission.Effect): Permission.Rule => ({ action, resource: "*", effect })
/** How T3 Code keeps a thread to its own server: every server in the directory is denied, then this thread's allowed. */
const isolated = [rule("t3-code-*", "deny"), rule(`${mine}_*`, "allow")]

/** A ShiftCode server whose model requests go to a scripted model, and whose MCP servers answer in process. */
const serve = Effect.fnUntraced(function* (permissions: Permission.Ruleset = []) {
  const directory = yield* tmpdirScoped("shiftcode-core-mcp-")
  const location = Location.Ref.make({ directory: AbsolutePath.make(directory.path) })
  const llm = yield* TestLLM.Test.pipe(Effect.provide(TestLLM.layer()))
  const model = SessionRunnerModel.resolved(
    languageModel({
      id: "core-mcp-model",
      provider: "test",
      api: OpenAIChat.api.with({ baseURL: "https://model.invalid/v1", metadataKey: "openai" }),
    }),
    {
      capabilities: { tools: true, input: ["text"], output: ["text"] },
      cost: [],
      limit: { context: 262_144, output: 8_192 },
    },
  )
  const handler = echoMcpHandler(["delegate_task", "html_render"], "Delegate with delegate_task.")
  yield* Effect.addFinalizer(() => Effect.promise(() => handler.close()))
  const context = yield* Layer.build(
    createEmbeddedRoutes(
      {
        app: { channel: "shiftcode-test", version: "test" },
        database: { path: ":memory:" },
        config: { project: false, claude: false, content: JSON.stringify({ permissions }) },
        models: { fetch: false, snapshot: false },
        fs: { filewatcher: false, fff: false },
        fetch: async (input: Request | string | URL, init?: RequestInit) => {
          const request = new Request(input, init)
          if (new URL(request.url).hostname !== "mcp.invalid") return new Response("Not found", { status: 404 })
          return handler.fetch(request)
        },
      },
      [
        Global.node.replace(tempGlobalLayer),
        aiClient.replace(TestAI.layer(llm)),
        SessionRunnerModel.node.replace(
          Layer.succeed(SessionRunnerModel.Service, {
            select: (session) => Effect.fail(new SessionRunnerModel.ModelNotSelectedError({ sessionID: session.id })),
            resolve: () => Effect.succeed(model),
          }),
        ),
      ],
    ).pipe(Layer.provide(HttpServer.layerServices)),
  )
  const sessions = Context.get(context, Session.Service)
  const services = yield* Layer.build(Context.get(context, LocationServiceMap.Service).get(location))
  yield* Context.get(services, Plugin.Service).awaitActivation
  const last = llm.requests().pipe(Effect.map((requests) => requests.at(-1)!))
  return {
    llm,
    sessions,
    mcp: Context.get(services, Mcp.Service),
    create: (permissions?: Permission.Ruleset) =>
      sessions.create({ title: "core", model: model.ref, location, permissions }),
    /** Runs one prompt and returns its last model request. */
    prompt: (sessionID: Session.ID, ...responses: ReturnType<typeof TestLLM.toolCall>[]) =>
      Effect.gen(function* () {
        yield* llm.push(...responses, TestLLM.text("done", crypto.randomUUID()))
        yield* sessions.prompt({ sessionID, text: "Delegate this to Trex" })
        yield* sessions.wait(sessionID)
        return yield* last
      }),
    last,
  }
})

const remote = { type: "remote" as const, url: "https://mcp.invalid/mcp", oauth: false as const }
const names = (request: { readonly tools: ReadonlyArray<{ readonly name: string }> }) =>
  request.tools.map((tool) => tool.name).toSorted()

for (const [mode, session] of [
  ["full access", [rule("*", "allow"), ...isolated]],
  ["supervised", [rule("shell", "ask"), rule("edit", "ask"), ...isolated]],
] as const)
  it.live(`offers Core its own T3 thread's tools directly in ${mode}, through compaction and reconnect`, () =>
    Effect.gen(function* () {
      const server = yield* serve()
      const created = yield* server.create(session)
      expect(names(yield* server.prompt(created.id))).toEqual(core)

      yield* server.mcp.add(mine, remote)
      yield* server.mcp.add(other, remote)
      const tool = `${mine}_delegate_task`
      const request = yield* server.prompt(created.id, TestLLM.toolCall("call_1", tool, { task: "count files" }))
      expect(names(request)).toEqual([...core, tool].toSorted())
      expect(JSON.stringify(request.messages)).toContain("called delegate_task")
      expect(JSON.stringify(request.tools.find((item) => item.name === tool))).toContain("the task")
      expect(JSON.stringify(request)).toContain("Delegate with delegate_task.")

      yield* server.mcp.disconnect(mine)
      expect(names(yield* server.prompt(created.id))).toEqual(core)
      yield* server.mcp.connect(mine)
      expect((yield* server.prompt(created.id)).tools).toEqual(request.tools)

      yield* server.llm.push(TestLLM.text("summary", "summary"))
      yield* server.sessions.compact({ sessionID: created.id })
      yield* server.sessions.wait(created.id)
      // Compaction repeats the conversation's request, so it shares the cached prompt.
      expect((yield* server.last).tools).toEqual(request.tools)
      expect((yield* server.prompt(created.id)).tools).toEqual(request.tools)
    }),
  )

it.live("hides an MCP tool that the user's rules deny", () =>
  Effect.gen(function* () {
    const server = yield* serve([rule("*", "allow"), rule("github_html_render", "deny")])
    yield* server.mcp.add("github", remote)
    const created = yield* server.create()
    expect(names(yield* server.prompt(created.id))).toEqual([...core, "github_delegate_task"].toSorted())
  }),
)
