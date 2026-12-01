// shiftcode: MoEShift's edit substring constraint. These tests run the real Session, runner, tools and request code in a
// release build, then send the recorded requests through the real HTTP client to read the bytes that go on the wire.
import { describe, expect } from "bun:test"
import path from "path"
import { LanguageModel, LLMClient, type LLMRequest } from "@opencode/ai/effect"
import { OpenAIChat } from "@opencode/ai/protocols/openai-chat"
import { RequestExecutor } from "@opencode/ai/route"
import { TestLLM } from "@opencode/ai/testing"
import { Agent } from "@opencode/core/agent"
import { App } from "@opencode/core/app"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Watcher } from "@opencode/core/filesystem/watcher"
import { Flag } from "@opencode/core/flag"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { LayerNodePlatform } from "@opencode/core/effect/app-node-platform"
import { Model } from "@opencode/core/model"
import { Provider } from "@opencode/core/provider"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { EditConstraint } from "@opencode/core/session/edit-constraint"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { tempGlobalLayer } from "./fixture/global"
import { initRepo } from "./fixture/git"
import { offlineModels } from "./fixture/models"
import { tmpdirScoped } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"

const route = OpenAIChat.route.with({ endpoint: { baseURL: "http://127.0.0.1:8080/v1" } })
const moeshift = LanguageModel.make({ id: "local", provider: "moeshift", route })
const lmstudio = LanguageModel.make({ id: "local", provider: "lmstudio", route })

/** A release build with `OPENCODE_FLAGS` set to `flags`, whose model is the session's provider at a loopback server. */
const release = (flags: string | undefined) => {
  const llm = TestLLM.testLayer()
  return Layer.merge(
    llm,
    AppNodeBuilder.build(LayerNode.group([Session.node, LocationServiceMap.node]), [
      Global.node.replace(tempGlobalLayer),
      offlineModels,
      Watcher.node.replace(Watcher.configured({ enabled: false })),
      LayerNodePlatform.llmClient.replace(llm),
      App.node.replace(App.configured({ channel: "shiftcode" })),
      SessionRunnerModel.node.replace(
        Layer.succeed(SessionRunnerModel.Service, {
          select: (session) => Effect.fail(new SessionRunnerModel.ModelNotSelectedError({ sessionID: session.id })),
          resolve: (session) =>
            Effect.succeed(
              SessionRunnerModel.resolved(session.model?.providerID === "moeshift" ? moeshift : lmstudio, {
                capabilities: { tools: true, input: ["text"], output: ["text"] },
                cost: [],
                limit: { context: 65_536, output: 8_192 },
              }),
            ),
        }),
      ),
    ]),
  ).pipe(Layer.provide(Layer.succeed(Flag.Overrides, flags)))
}

const it = testEffect(Layer.empty)

const ref = (providerID: string) =>
  Model.Ref.make({ id: Model.ID.make("local"), providerID: Provider.ID.make(providerID) })

/** Reads a.txt, edits it, then answers; returns the three model requests. */
const session = (directory: string, providerID = "moeshift") =>
  Effect.gen(function* () {
    const llm = yield* TestLLM.Test
    const sessions = yield* Session.Service
    yield* llm.push(
      TestLLM.toolCall("call_read", "read", { path: "a.txt" }),
      TestLLM.toolCall("call_edit", "edit", { path: "a.txt", oldString: "two", newString: "TWO" }),
      TestLLM.text("Done", "done"),
    )
    const created = yield* sessions.create({
      location: { directory: AbsolutePath.make(directory) },
      agent: Agent.ID.make("build"),
      model: ref(providerID),
    })
    yield* sessions.prompt({ sessionID: created.id, text: "Change two to TWO in a.txt" })
    yield* sessions.wait(created.id)
    return yield* llm.requests()
  })

const project = Effect.gen(function* () {
  const tmp = yield* tmpdirScoped()
  yield* Effect.promise(() => initRepo(tmp.path))
  yield* Effect.promise(() => Bun.write(path.join(tmp.path, "a.txt"), "one\r\ntwo\r\nthree\r\n"))
  return tmp.path
})

/** The JSON body the HTTP client sends for `request`. */
const wire = (request: LLMRequest) =>
  Effect.gen(function* () {
    const sent: string[] = []
    const fetch = async (...[, init]: Parameters<typeof globalThis.fetch>) => {
      sent.push(String(init?.body))
      return new Response('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
        headers: { "content-type": "text/event-stream" },
      })
    }
    yield* LLMClient.generate({ ...request, fetch: fetch as typeof globalThis.fetch }).pipe(
      Effect.exit,
      Effect.provide(LLMClient.layer.pipe(Layer.provide(RequestExecutor.layer), Layer.provide(FetchHttpClient.layer))),
    )
    return sent[0]!
  })

const constraint = (request: LLMRequest) =>
  (request.http?.body as ReturnType<typeof EditConstraint.body>)?.moeshift.substring_constraint

describe("MoEShift edit substring constraint", () => {
  it.live("sends the files the session read, as they are on disk at each request", () =>
    Effect.gen(function* () {
      const directory = yield* project
      const requests = yield* session(directory).pipe(Effect.provide(release("edit_constraint")))
      expect(requests).toHaveLength(3)
      const file = path.join(directory, "a.txt")

      // Nothing was read before the first request.
      expect(requests[0]!.http).toBeUndefined()
      // The file as read: the LF view the read tool showed, which is what the edit tool matches.
      expect(constraint(requests[1]!)).toEqual({
        path_argument: "path",
        text_argument: "oldString",
        files: { [file]: "one\ntwo\nthree\n" },
      })
      // Read again from disk after the edit, not taken from the read call's output.
      expect(constraint(requests[2]!)?.files).toEqual({ [file]: "one\nTWO\nthree\n" })
      expect(yield* Effect.promise(() => Bun.file(file).text())).toBe("one\r\nTWO\r\nthree\r\n")
    }),
  )

  it.live("leaves the prompt byte for byte as it is without the field", () =>
    Effect.gen(function* () {
      const directory = yield* project
      const on = yield* session(directory).pipe(Effect.provide(release("edit_constraint")))
      yield* Effect.promise(() => Bun.write(path.join(directory, "a.txt"), "one\r\ntwo\r\nthree\r\n"))
      const off = yield* session(directory).pipe(Effect.provide(release(undefined)))
      expect(off.map((request) => request.http)).toEqual([undefined, undefined, undefined])

      for (const index of [1, 2]) {
        const sent = yield* wire(on[index]!)
        const parsed = JSON.parse(sent) as Record<string, unknown>
        expect(parsed.moeshift).toBeDefined()
        expect(parsed.moeshift).toEqual(on[index]!.http?.body?.moeshift)
        // The same request without the field, and a whole separate run with the flag off, send exactly the rest.
        const { moeshift: _, ...rest } = parsed
        const without = yield* wire({ ...on[index]!, http: undefined })
        expect(JSON.stringify(rest)).toBe(without)
        // Each run has its own temporary global directory, which the environment section names.
        const same = (body: string) => body.replaceAll(/opencode-core-test-\w+/g, "global")
        expect(same(without)).toBe(same(yield* wire(off[index]!)))
      }
    }),
  )

  it.live("keeps read and edit out of full Code Mode, where MoEShift couldn't see them", () =>
    Effect.gen(function* () {
      const directory = yield* project
      const names = (request: LLMRequest) => request.tools.map((tool) => tool.name)
      // Release builds offer edit directly; full Code Mode moves it into execute programs.
      const codemode = yield* session(directory).pipe(Effect.provide(release("full_codemode")))
      expect(names(codemode[0]!)).toContain("execute")
      expect(names(codemode[0]!)).not.toContain("edit")
      yield* Effect.promise(() => Bun.write(path.join(directory, "a.txt"), "one\r\ntwo\r\nthree\r\n"))
      const constrained = yield* session(directory).pipe(Effect.provide(release("full_codemode,edit_constraint")))
      expect(names(constrained[0]!)).toEqual(expect.arrayContaining(["execute", "read", "edit"]))
      expect(constraint(constrained[1]!)?.files).toEqual({ [path.join(directory, "a.txt")]: "one\ntwo\nthree\n" })
    }),
  )

  it.live("is off for other providers and without the flag", () =>
    Effect.gen(function* () {
      const directory = yield* project
      const other = yield* session(directory, "lmstudio").pipe(Effect.provide(release("edit_constraint")))
      expect(other.map((request) => request.http)).toEqual([undefined, undefined, undefined])
      // Opt-in only: `all` doesn't turn it on.
      yield* Effect.promise(() => Bun.write(path.join(directory, "a.txt"), "one\r\ntwo\r\nthree\r\n"))
      const all = yield* session(directory).pipe(Effect.provide(release("all")))
      expect(all.map((request) => request.http)).toEqual([undefined, undefined, undefined])
    }),
  )
})

describe("EditConstraint.body", () => {
  const files = { "/p/a.ts": "x" }
  const schema = (names: Record<string, string>) => ({
    type: "object",
    properties: Object.fromEntries(
      Object.entries({ path: "File to edit", oldString: "Old", newString: "New" }).map(([key, description]) => [
        names[key] ?? key,
        { type: "string", description },
      ]),
    ),
  })
  const registered = { name: "edit", inputSchema: schema({}) }

  it.effect("takes the argument names the model sees", () =>
    Effect.sync(() => {
      expect(EditConstraint.body(files, registered, registered)?.moeshift.substring_constraint).toEqual({
        path_argument: "path",
        text_argument: "oldString",
        files,
      })
      // A tool profile that renames the parameters, as experimental.tool_profile "qwen" does.
      const qwen = { name: "edit", inputSchema: schema({ path: "file_path", oldString: "old_string" }) }
      expect(EditConstraint.body(files, registered, qwen)?.moeshift.substring_constraint).toMatchObject({
        path_argument: "file_path",
        text_argument: "old_string",
      })
    }),
  )

  it.effect("sends nothing without files or a direct edit tool", () =>
    Effect.sync(() => {
      expect(EditConstraint.body(undefined, registered, registered)).toBeUndefined()
      expect(EditConstraint.body(files, undefined, undefined)).toBeUndefined()
    }),
  )
})
