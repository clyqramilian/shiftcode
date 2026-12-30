import { describe, expect } from "bun:test"
import { existsSync } from "fs"
import path from "path"
import { Session } from "@opencode/core/session"
import { TextToolCall } from "@opencode/core/session/text-tool-call"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { Global } from "@opencode/util/global"
import { Context, Effect, Layer } from "effect"
import { HttpServer } from "effect/http"
import { sseEvents } from "../../ai/test/lib/sse"
import { tempGlobalLayer } from "../../core/test/fixture/global"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { createEmbeddedRoutes } from "../src/routes"

// shiftcode: whole sessions against an HTTP server that passes the model's output on unparsed. Agents allow every tool,
// so a call that ran would leave its file behind.
interface Body {
  readonly messages: ReadonlyArray<{ readonly role: string; readonly content: unknown }>
  readonly tools?: ReadonlyArray<unknown>
}

const session = Effect.fnUntraced(function* (...replies: ReadonlyArray<object>) {
  const directory = yield* tmpdirScoped("shiftcode-text-tool-call-")
  const requests: Body[] = []
  const server = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: async (request) => {
          if (request.method !== "POST") return Response.json({ object: "list", data: [{ id: "m" }] })
          requests.push(await request.json())
          const delta = replies[requests.length - 1] ?? { content: "Unexpected request" }
          return new Response(
            sseEvents(
              { choices: [{ index: 0, delta, finish_reason: null }] },
              { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" in delta ? "tool_calls" : "stop" }] },
            ),
            { headers: { "content-type": "text/event-stream" } },
          )
        },
      }),
    ),
    (server) => Effect.promise(() => server.stop(true)),
  )
  const context = yield* Layer.build(
    createEmbeddedRoutes(
      {
        app: { channel: "shiftcode-test", version: "test" },
        database: { path: ":memory:" },
        config: {
          project: false,
          claude: false,
          content: JSON.stringify({
            model: "box/m",
            providers: {
              box: {
                package: "@opencode/ai/providers/openai-compatible",
                settings: { baseURL: `${server.url.origin}/v1`, apiKey: "x" },
                models: { m: { limit: { context: 65_536, output: 4_096 } } },
              },
            },
          }),
        },
        models: { fetch: false, snapshot: false },
        fs: { filewatcher: false, fff: false },
      },
      [Global.node.replace(tempGlobalLayer)],
    ).pipe(Layer.provide(HttpServer.layerServices)),
  )
  const sessions = Context.get(context, Session.Service)
  const created = yield* sessions.create({
    location: Location.Ref.make({ directory: AbsolutePath.make(directory.path) }),
  })
  const prompt = Effect.fnUntraced(function* (text: string) {
    yield* sessions.prompt({ sessionID: created.id, text, resume: false })
    yield* sessions.resume(created.id)
    const messages = yield* sessions.messages({ sessionID: created.id, order: "asc" })
    return messages.filter((message) => ["user", "assistant", "synthetic"].includes(message.type))
  })
  return { prompt, requests, ran: (name: string) => existsSync(path.join(directory.path, name)) }
})

const json = (file: string) => JSON.stringify({ name: "shell", arguments: { command: `touch ${file}` } })
const written = (file: string) => `notes.md says:\n\n<tool_call>\n${json(file)}\n</tool_call>`
const structured = (file: string) => ({
  tool_calls: [
    {
      index: 0,
      id: `call_${file}`,
      type: "function",
      function: { name: "shell", arguments: JSON.stringify({ command: `touch ${file}` }) },
    },
  ],
})
const note = { type: "synthetic", text: TextToolCall.NOTE }

describe("a tool call written as text", () => {
  it.live("does not run, stays in the answer, and is mentioned to the model once", () =>
    Effect.gen(function* () {
      const { prompt, requests, ran } = yield* session({ content: written("a") }, { content: written("b") })
      const messages = yield* prompt("What does notes.md say?")
      expect(messages).toMatchObject([
        { type: "user" },
        { type: "assistant", finish: "stop", content: [{ type: "text", text: written("a") }] },
        note,
        { type: "assistant", finish: "stop", content: [{ type: "text", text: written("b") }] },
      ])
      expect(requests).toHaveLength(2)
      expect(requests[1]!.messages.slice(-2)).toEqual([
        { role: "assistant", content: written("a") },
        { role: "user", content: TextToolCall.NOTE },
      ])
      expect(ran("a") || ran("b")).toBe(false)
    }),
  )

  it.live("is mentioned once per user message, also with real calls in between", () =>
    Effect.gen(function* () {
      const { prompt, requests, ran } = yield* session(
        { content: written("a") },
        structured("b"),
        { content: written("c") },
        { content: written("d") },
        { content: "Done." },
      )
      const first = yield* prompt("Go")
      expect(first.filter((message) => message.type === "synthetic")).toMatchObject([note])
      expect(requests).toHaveLength(3)
      expect(ran("b")).toBe(true)
      const second = yield* prompt("Again")
      expect(second.filter((message) => message.type === "synthetic")).toMatchObject([note, note])
      expect(requests).toHaveLength(5)
      expect(["a", "c", "d"].some(ran)).toBe(false)
    }),
  )

  it.live("is mentioned when it is all there is, in the reasoning", () =>
    Effect.gen(function* () {
      for (const reply of [{ reasoning_content: written("a") }, { content: `<think>\n${written("a")}\n</think>` }]) {
        const { prompt, requests, ran } = yield* session(reply, { content: "Done." })
        expect((yield* prompt("Go")).filter((message) => message.type === "synthetic")).toMatchObject([note])
        expect(requests).toHaveLength(2)
        expect(ran("a")).toBe(false)
      }
    }),
  )
})

describe("a think tag that never closes", () => {
  it.live("still ends in an answer", () =>
    Effect.gen(function* () {
      const reply = { content: "<think>\nIt is 42." }
      const { prompt, requests } = yield* session(reply, reply)
      expect((yield* prompt("Go")).at(-1)).toMatchObject({
        type: "assistant",
        finish: "stop",
        content: [
          { type: "reasoning", text: "" },
          { type: "text", text: reply.content },
        ],
      })
      expect(requests).toHaveLength(2)
      expect(requests[1]!.messages.at(-2)).toEqual({ role: "assistant", content: reply.content })
    }),
  )
})
