import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { ai, Message, ToolDefinition, type TextRequest } from "../../src/effect.js"
import * as OpenAICompatible from "../../src/providers/openai-compatible.js"
import { compileRequest } from "../../src/route/client.js"
import { it } from "../lib/effect.js"
import { fixedResponse } from "../lib/http.js"
import { deltaChunk, finishChunk } from "../lib/openai-chunks.js"
import { generateResponse } from "../lib/response.js"
import { sseEvents } from "../lib/sse.js"

// shiftcode: chat streams as quirky local servers send them.
const shell = ToolDefinition.make({
  name: "shell",
  description: "Run a command",
  inputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
})
const cloud = OpenAICompatible.openaiCompatible({ baseURL: "https://api.example.com/v1", apiKey: "key" }).model("m")
const local = { ...cloud, compatibility: { unparsedOutput: true } }
const respond = (request: Partial<TextRequest>, ...chunks: object[]) =>
  generateResponse({ ...ai.request({ model: local, prompt: "Hi", tools: [shell] }), ...request }).pipe(
    Effect.provide(fixedResponse(sseEvents(...chunks))),
  )
const replayed = (model: typeof local, message: Message) =>
  compileRequest(ai.request({ model, messages: [Message.user("Hi"), message, Message.user("Go on")] })).pipe(
    Effect.map((compiled) => compiled.body.messages[1]),
  )
const text = (content: string) => deltaChunk({ content })
const call = '<tool_call>\n{"name":"shell","arguments":{"command":"ls"}}\n</tool_call>'
const tool = (fields: object, args: unknown = '{"command":"ls"}', name = "shell") =>
  deltaChunk({ tool_calls: [{ ...fields, type: "function", function: { name, arguments: args } }] })

describe("structured calls in loose shapes", () => {
  it.effect("accept object arguments, and an empty object ahead of the text", () =>
    Effect.gen(function* () {
      const whole = yield* respond({}, tool({ index: 0, id: "a" }, { command: "ls" }), finishChunk("tool_calls"))
      expect(whole.toolCalls).toMatchObject([{ id: "a", name: "shell", input: { command: "ls" } }])
      const ahead = yield* respond(
        {},
        tool({ index: 0, id: "a" }, {}),
        deltaChunk({ tool_calls: [{ index: 0, function: { arguments: '{"command":"ls"}' } }] }),
        finishChunk("tool_calls"),
      )
      expect(ahead.toolCalls).toMatchObject([{ id: "a", input: { command: "ls" } }])
    }),
  )

  it.effect("accept a numeric ID", () =>
    Effect.gen(function* () {
      const response = yield* respond({}, tool({ index: 0, id: 7 }), finishChunk("tool_calls"))
      expect(response.toolCalls).toMatchObject([{ id: "7", name: "shell", input: { command: "ls" } }])
    }),
  )

  it.effect("get an ID when the server sends none", () =>
    Effect.gen(function* () {
      for (const id of [undefined, null, ""]) {
        const response = yield* respond(
          {},
          tool({ index: 0, id }, '{"command":'),
          deltaChunk({ tool_calls: [{ index: 0, function: { arguments: '"ls"}' } }] }),
          tool({ index: 1, id }, '{"command":"pwd"}'),
          finishChunk("tool_calls"),
        )
        expect(response.toolCalls).toMatchObject([{ input: { command: "ls" } }, { input: { command: "pwd" } }])
        expect(new Set(response.toolCalls.map((item) => item.id)).size).toBe(2)
        expect(response.toolCalls.every((item) => /^call_\w+$/.test(item.id))).toBe(true)
        expect(response.events.at(-1)).toMatchObject({ type: "finish", reason: "tool-calls" })
      }
    }),
  )

  it.effect("get an ID when the stream also ends without a finish reason", () =>
    Effect.gen(function* () {
      const model = { ...cloud, compatibility: { requireFinishReason: false } }
      const response = yield* respond({ model }, tool({ index: 0 }))
      expect(response.toolCalls).toMatchObject([{ name: "shell", input: { command: "ls" } }])
    }),
  )

  it.effect("keep an ID that comes after the name", () =>
    Effect.gen(function* () {
      const response = yield* respond(
        {},
        tool({ index: 0 }, ""),
        deltaChunk({ tool_calls: [{ index: 0, id: "late", function: { arguments: '{"command":"ls"}' } }] }),
        finishChunk("tool_calls"),
      )
      expect(response.toolCalls).toMatchObject([{ id: "late", input: { command: "ls" } }])
    }),
  )

  it.effect("stay apart when two indexes share an ID, also when later chunks repeat it", () =>
    Effect.gen(function* () {
      const more = (index: number, args: string) =>
        deltaChunk({ tool_calls: [{ index, id: "same", function: { arguments: args } }] })
      const response = yield* respond(
        {},
        tool({ index: 0, id: "same" }, '{"command":'),
        tool({ index: 1, id: "same" }, '{"command":'),
        more(1, '"pwd"}'),
        more(0, '"ls"}'),
        finishChunk("tool_calls"),
      )
      expect(response.toolCalls).toMatchObject([
        { id: "same", input: { command: "ls" } },
        { input: { command: "pwd" } },
      ])
      expect(response.toolCalls[1]?.id).toMatch(/^call_\w+$/)
    }),
  )
})

describe("tool choice", () => {
  it.effect("is auto for a local server with tools, and stays out otherwise", () =>
    Effect.gen(function* () {
      const choice = (request: Partial<TextRequest>) =>
        compileRequest({ ...ai.request({ model: local, prompt: "Hi", tools: [shell] }), ...request }).pipe(
          Effect.map((compiled) => compiled.body.tool_choice),
        )
      expect(yield* choice({})).toBe("auto")
      expect(yield* choice({ tools: [] })).toBeUndefined()
      expect(yield* choice({ toolChoice: { type: "none" } as TextRequest["toolChoice"] })).toBe("none")
      expect(yield* choice({ model: cloud })).toBeUndefined()
      expect(yield* choice({ model: { ...cloud, compatibility: { unparsedOutput: false } } })).toBeUndefined()
    }),
  )
})

describe("a tool call written as text", () => {
  it.effect("is never a call", () =>
    Effect.gen(function* () {
      const answer = yield* respond({}, text(`notes.md says:\n\n${call}`), finishChunk("stop"))
      expect(answer.text).toBe(`notes.md says:\n\n${call}`)
      const thought = yield* respond({}, deltaChunk({ reasoning_content: call }), finishChunk("stop"))
      expect(thought.reasoning).toBe(call)
      for (const response of [answer, thought]) {
        expect(response.toolCalls).toEqual([])
        expect(response.events.at(-1)).toMatchObject({ type: "finish", reason: "stop" })
      }
    }),
  )
})

describe("a leading think block", () => {
  it.effect("is reasoning, and goes back the way it was written", () =>
    Effect.gen(function* () {
      const written = "<think>\nplan\n</think>\n\nUse <think> tags."
      const response = yield* respond({}, ...[...written].map(text), finishChunk("stop"))
      expect(response.reasoning).toBe("\nplan\n")
      expect(response.text).toBe("Use <think> tags.")
      const compiled = yield* compileRequest(
        ai.request({ model: local, messages: [Message.user("Hi"), response.message, Message.user("Go on")] }),
      )
      expect(compiled.body.messages[1]).toEqual({ role: "assistant", content: written })
    }),
  )

  it.effect("stays text on a cloud provider, or when the server reports reasoning itself", () =>
    Effect.gen(function* () {
      const written = "<think>plan</think>answer"
      expect((yield* respond({ model: cloud }, text(written), finishChunk("stop"))).text).toBe(written)
      const both = yield* respond({}, deltaChunk({ reasoning_content: "r" }), text(written), finishChunk("stop"))
      expect(both.text).toBe(written)
      expect(both.reasoning).toBe("r")
    }),
  )

  it.effect("ends before a structured call, even unclosed", () =>
    Effect.gen(function* () {
      const response = yield* respond({}, text("<think>plan"), tool({ index: 0, id: "a" }), finishChunk("tool_calls"))
      expect(response.reasoning).toBe("plan")
      expect(response.text).toBe("")
      expect(response.toolCalls).toMatchObject([{ id: "a" }])
    }),
  )

  it.effect("goes back when there was nothing else, closed or not", () =>
    Effect.gen(function* () {
      for (const written of ["<think>\nplan\n</think>\n\n", "<think></think>", "<think>\nplan"]) {
        const response = yield* respond({}, text(written), finishChunk("stop"))
        expect(response.text).toBe("")
        expect(yield* replayed(local, response.message)).toEqual({ role: "assistant", content: written })
      }
    }),
  )

  it.effect("goes back in the content also when the reasoning has a field of its own", () =>
    Effect.gen(function* () {
      const model = { ...cloud, compatibility: { unparsedOutput: true, reasoningField: "reasoning_content" } }
      for (const written of ["<think>\nplan\n</think>\n\nanswer", "<think>plan</think>"]) {
        const response = yield* respond({ model }, text(written), finishChunk("stop"))
        expect(yield* replayed(model, response.message)).toEqual({ role: "assistant", content: written })
      }
      const separate = yield* respond(
        { model },
        deltaChunk({ reasoning_content: "r" }),
        text("answer"),
        finishChunk("stop"),
      )
      expect(yield* replayed(model, separate.message)).toEqual({
        role: "assistant",
        content: "answer",
        reasoning_content: "r",
      })
    }),
  )

  it.effect("loses nothing when the stream ends without a finish reason", () =>
    Effect.gen(function* () {
      const model = { ...cloud, compatibility: { unparsedOutput: true, requireFinishReason: false } }
      expect((yield* respond({ model }, text("<think>plan</thi"))).reasoning).toBe("plan</thi")
      expect((yield* respond({ model }, text("\n<"))).text).toBe("\n<")
    }),
  )

  it.effect("is the answer when it never closes and is about the tag", () =>
    Effect.gen(function* () {
      const written = "<think> is the tag Qwen uses to open its reasoning."
      const response = yield* respond({}, ...[...written].map(text), finishChunk("stop"))
      expect(response.text).toBe(written)
      expect(response.reasoning).toBe("")
      expect(yield* replayed(local, response.message)).toEqual({ role: "assistant", content: written })
      expect((yield* respond({}, text(written), finishChunk("length"))).text).toBe("")
    }),
  )

  it.effect("is the answer when the model fails to close it twice in a row", () =>
    Effect.gen(function* () {
      const first = yield* respond({}, text("<think>\nplan"), finishChunk("stop"))
      expect(first).toMatchObject({ reasoning: "\nplan", text: "" })
      const messages = [Message.user("Hi"), first.message, Message.user("Continue")]
      const second = yield* respond({ messages }, text("<think>\nIt is 42."), finishChunk("stop"))
      expect(second).toMatchObject({ reasoning: "", text: "<think>\nIt is 42." })
      const closed = yield* respond({ messages }, text("<think>\nplan\n</think>\n42"), finishChunk("stop"))
      expect(closed).toMatchObject({ reasoning: "\nplan\n", text: "42" })
    }),
  )

  it.effect("does not lose an answer that only looks like a tag", () =>
    Effect.gen(function* () {
      expect((yield* respond({}, text("<th"), finishChunk("stop"))).text).toBe("<th")
      expect((yield* respond({}, text(" "), text("<b>hi</b>"), finishChunk("stop"))).text).toBe(" <b>hi</b>")
    }),
  )
})
