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

import { LLMClient, Message } from "@opencode/ai/effect"
import { Effect, Stream } from "effect"
import { Database } from "../database/database.js"
import { Instance } from "../instance/service.js"
import { Plugin } from "../plugin/service.js"
import { SessionContext } from "./context.js"
import { SessionHistory } from "./history.js"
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
 * Prepares the warm-up for `session`, which is not stored, and sends it when its server is on this machine and
 * `idle` still holds. The output is read to the end and discarded.
 */
export const run = Effect.fn("SessionWarmup.run")(function* (input: {
  readonly session: SessionSchema.Info
  readonly idle: Effect.Effect<boolean>
}) {
  const instances = yield* Instance.Service
  const llm = yield* LLMClient.Service
  const prepared = yield* prepare(input.session).pipe(instances.provide(input.session))
  const baseURL = prepared.request.model.route.endpoint.baseURL ?? ""
  if (!isLoopback(baseURL)) return { status: "remote", baseURL } satisfies Outcome
  if (!(yield* input.idle)) return { status: "busy" } satisfies Outcome
  yield* llm.stream(prepared.request, prepared.options).pipe(Stream.runDrain)
  return { status: "sent", baseURL } satisfies Outcome
})

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"])

export const isLoopback = (baseURL: string) => URL.canParse(baseURL) && LOOPBACK.has(new URL(baseURL).hostname)
