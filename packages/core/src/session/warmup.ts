export * as SessionWarmup from "./warmup.js"

// shiftcode: prompt warm-up for local single-slot servers such as MoEShift.
//
// A new session's first request reads the whole system prompt and tool list before the first output token, which
// takes tens of seconds on a local model. The warm-up sends that prefix while the user is still typing: the request the
// first step of a new Session would send, built by the same code path, with a short placeholder user message and one
// output token. The server keeps a checkpoint just before the latest user message, so the real first request, which
// starts with the same bytes, restores it and reads only the new message.
//
// Nothing is stored: the Session it stands in for is never created, and no message, title or usage is recorded.
//
// An existing Session is warmed the same way with its next request: its history, then the user's unsent draft as the
// new message, built by the runner's own request code (`SessionContext.primaryRequest`). The interface asks for one when
// the Session is shown idle and again while the user types, so the real request reuses the history and the draft's
// matching start. Building it records nothing either: history is read with `SessionHistory.preview`.

import { LLMClient, Message } from "@opencode/ai/effect"
import { DateTime, Effect, Stream } from "effect"
import { Agent } from "../agent.js"
import { Database } from "../database/database.js"
import { Instance } from "../instance/service.js"
import { Plugin } from "../plugin/service.js"
import { SessionCompaction } from "./compaction.js"
import { SessionContext } from "./context.js"
import { SessionHistory } from "./history.js"
import { SessionMessage } from "./message.js"
import { SessionModelRequest } from "./model-request.js"
import type { SessionSchema } from "./schema.js"

/** The placeholder user message. Kept short so that no later checkpoint replaces the one before it. */
export const PROMPT = "Hi"

export type Outcome =
  | { readonly status: "sent"; readonly baseURL: string }
  /** The model is served from another machine, where a warm-up would cost money and cache nothing for us. */
  | { readonly status: "remote"; readonly baseURL: string }
  /** A Session request started while the warm-up was prepared, and it must not queue behind it. */
  | { readonly status: "busy" }
  /** An existing Session's next step would not send this request: it compacts first, or records new instructions. */
  | { readonly status: "skipped"; readonly reason: string }

/** The request the first step of `session` would send, with {@link PROMPT} as its message and one output token. */
export const prepare = Effect.fn("SessionWarmup.prepare")(function* (session: SessionSchema.Info) {
  // The plugins' context hooks shape the system prompt, so the warm-up waits for them like the runner does.
  yield* Plugin.awaitActivation
  const context = yield* SessionContext.Service
  const database = yield* Database.Service
  const selected = yield* context.selectUnsaved(session)
  const model = yield* context.resolveModel(session, { kind: "primary", agent: selected.agent.id })
  // Without stored instruction state this renders the baseline that the first request commits.
  const history = yield* SessionHistory.preview(database.db, session.id, selected.instructions, model.ref)
  const transcript = SessionModelRequest.baseTranscript({
    agent: selected.agent.info,
    model,
    tools: selected.tools,
    initial: history.initial,
    messages: [],
  })
  const prepared = yield* context.request.primary({
    session,
    agent: selected.agent.id,
    model,
    tools: selected.tools,
    system: transcript.system,
    messages: [Message.user(PROMPT)],
  })
  return { request: { ...prepared.request, maxTokens: 1 }, options: prepared.options }
})

/**
 * The request the next step of the stored `session` would send, with `draft` (or {@link PROMPT} when empty) as the new
 * user message and one output token, or why that step would send something else.
 */
export const prepareNext = Effect.fn("SessionWarmup.prepareNext")(function* (
  session: SessionSchema.Info,
  draft: string,
) {
  yield* Plugin.awaitActivation
  const context = yield* SessionContext.Service
  const compaction = yield* SessionCompaction.Service
  const database = yield* Database.Service
  const selected = yield* context.select(session.id)
  const model = yield* context.resolveModel(selected.session, { kind: "primary", agent: selected.agent.id })
  const history = yield* SessionHistory.preview(database.db, session.id, selected.instructions, model.ref)
  // The step would first record the changed instructions as a message, which a warm-up must not do.
  if (history.instructionUpdate !== "") return { status: "skipped", reason: "instructions changed" } satisfies Outcome
  const user: SessionMessage.User = {
    id: SessionMessage.ID.create(),
    type: "user",
    text: draft.length === 0 ? PROMPT : draft,
    time: { created: yield* DateTime.now },
  }
  const loaded: SessionContext.Loaded = {
    session: selected.session,
    agent: selected.agent,
    model,
    initial: history.initial,
    messages: [...history.messages, user],
    tools: selected.tools,
  }
  const estimate = SessionCompaction.estimatePrompt(loaded)
  if (compaction.due(loaded, estimate)) return { status: "skipped", reason: "compaction due" } satisfies Outcome
  const prepared = yield* SessionContext.primaryRequest(context.request, loaded, { estimate })
  return { status: "ready" as const, request: { ...prepared.request, maxTokens: 1 }, options: prepared.options }
})

/** Whether the model the stored `session` would use is served from this machine. Location-scoped. */
export const servedLocally = Effect.fn("SessionWarmup.servedLocally")(function* (session: SessionSchema.Info) {
  const agents = yield* Agent.Service
  const context = yield* SessionContext.Service
  const agent = yield* agents.select(session.agent)
  const model = yield* context.resolveModel(session, { kind: "primary", agent: agent.id })
  return isLoopback(model.model.route.endpoint.baseURL ?? "")
})

/**
 * Prepares the warm-up for `session` and sends it when its server is on this machine and `idle` still holds: the first
 * request of a new Session when `session` is not stored, or with `next`, the next request of a stored one. The output
 * is read to the end and discarded.
 */
export const run = Effect.fn("SessionWarmup.run")(function* (input: {
  readonly session: SessionSchema.Info
  readonly idle: Effect.Effect<boolean>
  readonly next?: { readonly draft: string }
}) {
  const instances = yield* Instance.Service
  const llm = yield* LLMClient.Service
  const next = input.next
  const prepared = yield* Effect.gen(function* () {
    if (next === undefined) return { status: "ready" as const, ...(yield* prepare(input.session)) }
    return yield* prepareNext(input.session, next.draft)
  }).pipe(instances.provide(input.session))
  if (prepared.status === "skipped") return prepared
  const baseURL = prepared.request.model.route.endpoint.baseURL ?? ""
  if (!isLoopback(baseURL)) return { status: "remote", baseURL } satisfies Outcome
  if (!(yield* input.idle)) return { status: "busy" } satisfies Outcome
  yield* llm.stream(prepared.request, prepared.options).pipe(Stream.runDrain)
  return { status: "sent", baseURL } satisfies Outcome
})

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"])

export const isLoopback = (baseURL: string) => URL.canParse(baseURL) && LOOPBACK.has(new URL(baseURL).hostname)
