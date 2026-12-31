import { TestAI, TestLLM } from "../../ai/test/lib/testing"
import { describe, expect } from "bun:test"
import path from "path"
import { AIError, StreamEvent, type TextRequest } from "../../ai/src/effect"
import { aiClient } from "@opencode/core/effect/app-node-platform"
import { Session } from "@opencode/core/session"
import type { SessionMessage } from "@opencode/core/session/message"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { Location } from "@opencode/schema/location"
import { AbsolutePath } from "@opencode/schema/schema"
import { Global } from "@opencode/util/global"
import { Context, Effect, Layer } from "effect"
import { HttpServer } from "effect/http"
import { OpenAIChat } from "../../ai/src/protocols/openai-chat"
import { languageModel } from "../../ai/test/lib/model"
import { tempGlobalLayer } from "../../core/test/fixture/global"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { createEmbeddedRoutes } from "../src/routes"

// shiftcode: whole sessions of a ShiftCode server against a scripted local server that enforces its window. It counts a
// token per 4 characters of the request, rejects what does not fit, ends a reply at its output limit, and remembers the
// last prompt, as a server with one slot and a prefix cache does.
type Reply =
  | { readonly text: string; readonly tokens?: number }
  | { readonly tool: string; readonly input: Record<string, unknown> }

type Seen = {
  readonly summary: boolean
  readonly prompt: number
  /** Tokens the prefix cache did not cover. */
  readonly fresh: number
  readonly outcome: "stop" | "length" | "rejected"
}

const isSummary = (request: TextRequest) => {
  const last = request.messages.at(-1)
  return last?.role === "user" && JSON.stringify(last.content).includes("structured summary")
}

const simulate = Effect.fnUntraced(function* (
  window: number,
  answer: (request: TextRequest, seen: ReadonlyArray<Seen>) => Reply,
  options: {
    /** The prompt tokens the server reports for a request of `prompt`. */
    readonly count?: (prompt: number, seen: ReadonlyArray<Seen>) => number
    readonly instructions?: string
  } = {},
) {
  // What the session uses now; a test can move it to another model.
  const live = { id: "small-window-model", window }
  const directory = yield* tmpdirScoped("shiftcode-small-window-")
  yield* Effect.promise(() =>
    Bun.write(
      path.join(directory.path, "big.txt"),
      Array.from({ length: 60_000 }, (_, index) => `line ${index + 1} of a long file`).join("\n"),
    ),
  )
  const instructions = options.instructions
  if (instructions) yield* Effect.promise(() => Bun.write(path.join(directory.path, "AGENTS.md"), instructions))
  const llm = yield* TestLLM.Test.pipe(Effect.provide(TestLLM.layer()))
  const seen: Seen[] = []
  let cached = ""
  yield* llm.serve((request) => {
    const text = JSON.stringify([
      request.system.map((part) => part.text),
      request.tools,
      request.messages.map((message) => [message.role, message.content]),
    ])
    const prompt = Math.ceil(text.length / 4)
    const summary = isSummary(request)
    if (prompt > live.window) {
      seen.push({ summary, prompt, fresh: 0, outcome: "rejected" })
      return TestLLM.failAfter(
        new AIError({ reason: new AIError.ContextOverflow({ message: `${prompt} tokens exceed ${live.window}` }) }),
      )
    }
    let shared = 0
    while (shared < text.length && text[shared] === cached[shared]) shared++
    cached = text
    const reply = answer(request, seen)
    const length = "text" in reply ? (reply.tokens ?? Math.ceil(reply.text.length / 4)) : 50
    const cut = length > Math.min(request.maxTokens ?? live.window, live.window - prompt)
    const reported = options.count?.(prompt, seen) ?? prompt
    seen.push({ summary, prompt, fresh: prompt - Math.floor(shared / 4), outcome: cut ? "length" : "stop" })
    return TestLLM.complete(
      {
        reason: cut ? "length" : "tool" in reply ? "tool-calls" : "stop",
        usage: { inputTokens: reported, nonCachedInputTokens: reported, outputTokens: length },
      },
      ...("tool" in reply
        ? [StreamEvent.toolCall({ id: `call-${seen.length}`, name: reply.tool, input: reply.input })]
        : [
            StreamEvent.textStart({ id: "text" }),
            StreamEvent.textDelta({ id: "text", text: cut ? "## Objective\n- cut o" : reply.text }),
            StreamEvent.textEnd({ id: "text" }),
          ]),
    )
  })
  const model = () =>
    SessionRunnerModel.resolved(
      languageModel({
        id: live.id,
        provider: "test",
        api: OpenAIChat.api.with({ baseURL: "http://127.0.0.1:9/v1", metadataKey: "openai" }),
      }),
      {
        capabilities: { tools: true, input: ["text"], output: ["text"] },
        cost: [],
        limit: { context: live.window, output: 8_192 },
      },
    )
  const context = yield* Layer.build(
    createEmbeddedRoutes(
      {
        app: { channel: "shiftcode-test", version: "test" },
        database: { path: ":memory:" },
        config: { project: instructions !== undefined, claude: false, content: "{}" },
        models: { fetch: false, snapshot: false },
        fs: { filewatcher: false, fff: false },
      },
      [
        Global.node.replace(tempGlobalLayer),
        aiClient.replace(TestAI.layer(llm)),
        SessionRunnerModel.node.replace(
          Layer.succeed(SessionRunnerModel.Service, {
            select: (session) => Effect.fail(new SessionRunnerModel.ModelNotSelectedError({ sessionID: session.id })),
            resolve: () => Effect.sync(model),
          }),
        ),
      ],
    ).pipe(Layer.provide(HttpServer.layerServices)),
  )
  const sessions = Context.get(context, Session.Service)
  const session = yield* sessions.create({
    location: Location.Ref.make({ directory: AbsolutePath.make(directory.path) }),
  })
  const run = Effect.fnUntraced(function* (text: string) {
    yield* sessions.prompt({ sessionID: session.id, text, resume: false })
    return yield* Effect.exit(sessions.resume(session.id))
  })
  return { live, run, seen, messages: sessions.messages({ sessionID: session.id, order: "asc" }) }
})

const compactions = (messages: ReadonlyArray<SessionMessage.Info>) =>
  messages.flatMap((message) => (message.type === "compaction" ? [message] : []))
const pages = (messages: ReadonlyArray<SessionMessage.Info>) =>
  messages.flatMap((message) =>
    message.type === "assistant"
      ? message.content.flatMap((part) =>
          part.type === "tool" && part.state.status === "completed"
            ? part.state.content.flatMap((item) => (item.type === "text" ? [item.text] : []))
            : [],
        )
      : [],
  )

const summary = { text: "## Objective\n- Read big.txt\n\n## Next Move\n1. Read the next page" }
/** Reads page after page of the file, `count` in all, then answers. */
const reader = (count: number) => {
  let page = 0
  return (request: TextRequest): Reply => {
    if (isSummary(request)) return summary
    if (page === count) return { text: "Read it all." }
    return { tool: "read", input: { path: "big.txt", offset: 1 + page++ * 2_000 } }
  }
}

describe("ShiftCode on a small window", () => {
  for (const window of [8_192, 16_384, 32_768, 65_536])
    it.live(`reads a large file page by page within ${window} tokens`, () =>
      Effect.gen(function* () {
        const { run, seen, messages } = yield* simulate(window, reader(24))
        expect(yield* run("Read big.txt")).toMatchObject({ _tag: "Success" })

        const history = yield* messages
        expect(history.findLast((message) => message.type === "assistant")).toMatchObject({ finish: "stop" })
        // Nothing the server had to reject or cut off, and every compaction worked the first time.
        expect(seen.filter((request) => request.outcome !== "stop")).toEqual([])
        const done = compactions(history)
        expect(done.length).toBeGreaterThan(0)
        expect(done.every((message) => message.status === "completed")).toBe(true)
        expect(seen.filter((request) => request.summary)).toHaveLength(done.length)

        // A page stays within its share of the window and says where to go on.
        const read = pages(history)
        expect(read).toHaveLength(24)
        for (const text of read) {
          expect(text.length / 4).toBeLessThan(window * 0.2)
          expect(text).toContain("Continue reading with offset:")
        }

        // The summary continues the conversation the server already holds instead of having it read again.
        const reread = seen.filter((request) => request.summary).map((request) => request.fresh / request.prompt)
        expect(Math.max(...reread)).toBeLessThan(0.45)
      }),
    )

  it.live("retries a summary that ran out of room with less conversation", () =>
    Effect.gen(function* () {
      const read = reader(8)
      // A model that thinks for 2,600 tokens before a summary, more than 8k has left once compaction is due.
      const { run, seen, messages } = yield* simulate(8_192, (request) =>
        isSummary(request) ? { ...summary, tokens: 2_600 } : read(request),
      )
      expect(yield* run("Read big.txt")).toMatchObject({ _tag: "Success" })

      const summaries = seen.filter((request) => request.summary)
      expect(summaries[0]).toMatchObject({ outcome: "length" })
      expect(summaries[1].prompt).toBeLessThan(summaries[0].prompt)
      expect(summaries.some((request) => request.outcome === "stop")).toBe(true)
      expect(compactions(yield* messages).every((message) => message.status === "completed")).toBe(true)
    }),
  )

  it.live("gives up on a summary that never fits after three tries", () =>
    Effect.gen(function* () {
      const read = reader(8)
      const { run, seen, messages } = yield* simulate(8_192, (request) =>
        isSummary(request) ? { ...summary, tokens: 100_000 } : read(request),
      )
      expect(yield* run("Read big.txt")).toMatchObject({ _tag: "Failure" })

      expect(seen.filter((request) => request.summary)).toHaveLength(3)
      expect(compactions(yield* messages)).toMatchObject([
        { status: "failed", error: { message: "Compaction summary reached the output token limit" } },
      ])
    }),
  )

  for (const [window, reads, tokens] of [
    [8_192, 3, 1_200],
    [16_384, 4, 3_000],
    [32_768, 4, 7_000],
  ] as const)
    it.live(`keeps a ${tokens}-token prompt whole that sets off compaction at ${window} tokens`, () =>
      Effect.gen(function* () {
        const read = reader(reads)
        const prompt = Array.from({ length: tokens / 8 }, (_, index) => `requirement ${index} must be kept`).join("\n")
        const answered: boolean[] = []
        const { run, seen, messages } = yield* simulate(window, (request) => {
          if (!isSummary(request))
            answered.push(JSON.stringify(request.messages).includes(JSON.stringify(prompt).slice(1, -1)))
          return read(request)
        })
        expect(yield* run("Read big.txt")).toMatchObject({ _tag: "Success" })
        expect(compactions(yield* messages)).toEqual([])
        expect(yield* run(prompt)).toMatchObject({ _tag: "Success" })

        expect(compactions(yield* messages)).toMatchObject([{ status: "completed" }])
        expect(answered.at(-1)).toBe(true)
        expect(seen.every((request) => request.outcome === "stop")).toBe(true)
        // The summary covers the conversation before the prompt, which the server still holds.
        expect(seen.at(-2)).toMatchObject({ summary: true })
        expect(seen.at(-2)!.fresh / seen.at(-2)!.prompt).toBeLessThan(0.45)
      }),
    )

  it.live("uses the whole window when the system prompt and tools alone pass the ceiling", () =>
    Effect.gen(function* () {
      const read = reader(8)
      const { run, seen, messages } = yield* simulate(
        8_192,
        (request, seen): Reply => (seen.length < 3 ? { text: "Hi." } : read(request)),
        { instructions: "Rule: keep it so.\n".repeat(820) },
      )
      for (const text of ["hello", "two", "three"]) expect(yield* run(text)).toMatchObject({ _tag: "Success" })
      expect(seen[0].prompt).toBeGreaterThan(6_144)
      expect(seen.map((request) => request.summary)).toEqual([false, false, false])

      // With the window full, compacting is worth it again.
      expect(yield* run("Read big.txt")).toMatchObject({ _tag: "Success" })
      const done = compactions(yield* messages)
      expect(done.length).toBeGreaterThan(0)
      expect(done.every((message) => message.status === "completed")).toBe(true)
    }),
  )

  it.live("moves to a smaller model with a summary that is large for it", () =>
    Effect.gen(function* () {
      const read = reader(6)
      const large = { text: summary.text + "\n- src/file.ts: a fact worth keeping about it".repeat(400) }
      const { live, run, seen, messages } = yield* simulate(
        65_536,
        (request): Reply => (isSummary(request) && live.window === 65_536 ? large : read(request)),
      )
      expect(yield* run("Read big.txt")).toMatchObject({ _tag: "Success" })
      expect(compactions(yield* messages)).toMatchObject([{ status: "completed" }])

      live.id = "smaller-model"
      live.window = 8_192
      for (const text of ["hello", "again"]) expect(yield* run(text)).toMatchObject({ _tag: "Success" })
      expect(compactions(yield* messages)).toMatchObject([{ status: "completed" }, { status: "completed" }])
      expect(seen.at(-1)!.prompt).toBeLessThan(4_000)
    }),
  )

  // Estimated above the window it is never sent. Below it, the server's refusal says the same.
  for (const [window, sent] of [
    [1_500, 0],
    [2_500, 1],
  ])
    it.live(`explains a first request that can't fit ${window} tokens instead of summarizing it`, () =>
      Effect.gen(function* () {
        const { run, seen, messages } = yield* simulate(window, () => summary)
        expect(yield* run("Read big.txt")).toMatchObject({ _tag: "Failure" })

        expect(seen.map((request) => request.summary)).toEqual(Array(sent).fill(false))
        expect(compactions(yield* messages)).toMatchObject([
          {
            status: "failed",
            error: {
              message: expect.stringMatching(
                new RegExp(
                  `your message take about [\\d,]+ tokens.*context window of ${window.toLocaleString("en-US")}\\.`,
                ),
              ),
            },
          },
        ])
      }),
    )

  it.live("refuses a prompt larger than the window, and carries on with the next one", () =>
    Effect.gen(function* () {
      const { run, seen, messages } = yield* simulate(8_192, (request) =>
        isSummary(request) ? summary : { text: "Hi." },
      )
      expect(yield* run("hello")).toMatchObject({ _tag: "Success" })
      expect(yield* run("a pasted log line\n".repeat(2_000))).toMatchObject({ _tag: "Failure" })
      expect(seen).toHaveLength(1)
      expect(yield* run("Never mind the log.")).toMatchObject({ _tag: "Success" })
      expect(compactions(yield* messages)).toMatchObject([
        { status: "failed", error: { message: expect.stringContaining("more than a context window of 8,192") } },
        { status: "completed" },
      ])
    }),
  )

  it.live("compacts at the end of the window when compacting at the ceiling makes no room", () =>
    Effect.gen(function* () {
      // After the first summary this server counts far more than the conversation has, so each one leaves about 24,000.
      const { run, seen, messages } = yield* simulate(32_768, reader(20), {
        count: (prompt, seen) => (seen.some((request) => request.summary) ? prompt + 21_196 : prompt),
      })
      expect(yield* run("Read big.txt")).toMatchObject({ _tag: "Success" })
      expect(compactions(yield* messages).every((message) => message.status === "completed")).toBe(true)
      // Without the change of threshold every reply is followed by another summary.
      const replies = seen.filter((request) => !request.summary).length
      expect(replies / (seen.length - replies)).toBeGreaterThan(2)
    }),
  )

  it.live("stops when compacting leaves the window full", () =>
    Effect.gen(function* () {
      const { run, seen, messages } = yield* simulate(32_768, reader(50), {
        count: (prompt, seen) => (seen.some((request) => request.summary) ? 32_000 : prompt),
      })
      expect(yield* run("Read big.txt")).toMatchObject({ _tag: "Failure" })

      expect(seen.filter((request) => request.summary)).toHaveLength(1)
      expect(compactions(yield* messages)).toMatchObject([
        { status: "completed" },
        { status: "failed", error: { message: expect.stringContaining("still 32,000 tokens") } },
      ])
    }),
  )
})
