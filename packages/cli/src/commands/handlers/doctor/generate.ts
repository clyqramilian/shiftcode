export * as Generate from "./generate"

import { randomUUID } from "node:crypto"
import { LocalServer } from "@opencode/util/local-server"
import { isRecord } from "@opencode/util/record"
import { Option } from "effect"
import { Probe } from "./probe"

// shiftcode: the opt-in checks, which do generate text. Every number comes from the server or from a clock here; one
// that neither gives is left out.

export type Target = {
  readonly baseURL: string
  readonly model: string
  readonly headers: Record<string, string>
  /** What the config adds to every request to this model. */
  readonly body?: Record<string, unknown>
  /** Values that must not appear in a message, whatever the server echoes. */
  readonly secrets: readonly string[]
}

type Reply = {
  readonly content: string
  readonly reasoning: string
  readonly calls: readonly { readonly name: string; readonly arguments: string }[]
  readonly finish?: string
  readonly timings?: Record<string, unknown>
  readonly usage?: Record<string, unknown>
  /** Milliseconds from sending the request to the first generated text. */
  readonly first?: number
}

/** Long enough to load a model and read the prompt on a slow machine. */
const TIMEOUT = 300_000
const TOOL = "report_status"
/** How models write a call when the server doesn't turn it into a structured one. */
const MARKUP =
  /<tool_call|<function[=_ ]|\[TOOL_CALLS\]|<\|tool|<\|python_tag\|>|functools\[|<minimax:tool_call|<\uFF5Ctool/i

export type ToolResult =
  | { readonly type: "called" }
  | { readonly type: "text" | "none" | "cut-off" | "bad-arguments" }
  | { readonly type: "error"; readonly message: string }

/** Whether the model's call to a tool arrives as a structured call. */
export async function tools(target: Target): Promise<ToolResult> {
  const reply = await send(target, {
    // Reasoning models think first.
    max_tokens: 2048,
    messages: [
      { role: "system", content: "You are a coding agent. Use the tools you are given." },
      { role: "user", content: `Call the ${TOOL} tool with status "ready". Write nothing else.` },
    ],
    tools: [
      {
        type: "function",
        function: {
          name: TOOL,
          description: "Report the current status.",
          parameters: {
            type: "object",
            properties: { status: { type: "string", description: "The status" } },
            required: ["status"],
          },
        },
      },
    ],
  })
  if ("error" in reply) return { type: "error", message: reply.error }
  const call = reply.calls.find((item) => item.name === TOOL)
  if (call) {
    const input = Option.getOrUndefined(Probe.decodeJson(call.arguments))
    return { type: isRecord(input) && typeof input.status === "string" ? "called" : "bad-arguments" }
  }
  if (MARKUP.test(reply.content + reply.reasoning) || (reply.content.includes(TOOL) && /[{(]/.test(reply.content)))
    return { type: "text" }
  return { type: reply.finish === "length" ? "cut-off" : "none" }
}

export type Speed = {
  readonly promptTokens?: number
  /** Tokens of the second request the server took from its cache. */
  readonly cachedTokens?: number
  readonly prefillTokensPerSecond?: number
  readonly decodeTokensPerSecond?: number
  /** Measured here, for the first and the second request. */
  readonly firstTokenMs: readonly (number | undefined)[]
}

/** Sends two requests that start with the same text, which no earlier request can have left in the cache. */
export async function speed(target: Target, context?: number): Promise<Speed | { readonly error: string }> {
  // About 1,500 tokens, or 500 when the context has no room for that.
  const lines = context !== undefined && context < 4096 ? 30 : 90
  const system = [
    `Session ${randomUUID()}. You answer questions about this inventory in one short sentence.`,
    ...Array.from({ length: lines }, (_, index) => `Item ${index}: shelf ${index % 7}, ${index * 3} pieces, checked.`),
  ].join("\n")
  const run = (question: string) =>
    send(target, {
      max_tokens: 64,
      messages: [
        { role: "system", content: system },
        { role: "user", content: question },
      ],
    })
  const first = await run("How many pieces of item 12 are there?")
  if ("error" in first) return first
  const second = await run("On which shelf is item 20?")
  if ("error" in second) return second
  const read = number(second.timings?.prompt_n)
  const reused = number(second.timings?.cache_n)
  const details = second.usage?.prompt_tokens_details
  return {
    ...defined({
      promptTokens:
        number(second.usage?.prompt_tokens) ?? (read !== undefined && reused !== undefined ? read + reused : undefined),
      cachedTokens: reused ?? (isRecord(details) ? number(details.cached_tokens) : undefined),
      prefillTokensPerSecond: rate(first.timings, "prompt"),
      decodeTokensPerSecond: rate(second.timings, "predicted"),
    }),
    firstTokenMs: [first.first, second.first],
  }
}

async function send(target: Target, body: Record<string, unknown>): Promise<Reply | { readonly error: string }> {
  const url = `${target.baseURL}/chat/completions`
  if (!LocalServer.isLocal(url)) throw new Error("The doctor only talks to local servers")
  const started = performance.now()
  return fetch(url, {
    method: "POST",
    headers: { ...target.headers, "content-type": "application/json" },
    body: JSON.stringify({
      ...target.body,
      ...body,
      model: target.model,
      stream: true,
      stream_options: { include_usage: true },
    }),
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT),
  })
    .then(async (response) => {
      if (response.status !== 200) {
        const body = await response.text()
        // A rejected key needs no words, and is what the server's are most likely to repeat.
        if (response.status === 401 || response.status === 403)
          return { error: `HTTP ${response.status}: the server wants a key it accepts` }
        return { error: `HTTP ${response.status}${reason(Option.getOrUndefined(Probe.decodeJson(body)), target)}` }
      }
      return read(response, target, started)
    })
    .catch((error: unknown) => {
      const failed = Probe.failure(error)
      return {
        error:
          failed.reason === "timeout" ? `no answer in ${TIMEOUT / 60_000} minutes` : `connection lost (${failed.code})`,
      }
    })
}

async function read(response: Response, target: Target, started: number): Promise<Reply | { readonly error: string }> {
  const reply = { content: "", reasoning: "" }
  const calls: { name: string; arguments: string }[] = []
  const last: { finish?: string; timings?: Record<string, unknown>; usage?: Record<string, unknown>; first?: number } =
    {}
  for await (const event of events(response)) {
    // Some servers send `"error": null` in every chunk.
    if (event.error !== undefined && event.error !== null)
      return { error: `the server reported an error${reason(event, target)}` }
    if (isRecord(event.timings)) last.timings = event.timings
    if (isRecord(event.usage)) last.usage = event.usage
    const choice: unknown = Array.isArray(event.choices) ? event.choices[0] : undefined
    if (!isRecord(choice)) continue
    if (typeof choice.finish_reason === "string") last.finish = choice.finish_reason
    // A server that ignores `stream` answers with a whole message.
    const delta = isRecord(choice.delta) ? choice.delta : isRecord(choice.message) ? choice.message : {}
    const content = text(delta.content)
    const reasoning = text(delta.reasoning_content) || text(delta.reasoning)
    const parts: unknown[] = Array.isArray(delta.tool_calls) ? delta.tool_calls : []
    if (isRecord(choice.delta) && (content || reasoning || parts.length)) last.first ??= performance.now() - started
    reply.content += content
    reply.reasoning += reasoning
    parts.filter(isRecord).forEach((part, position) => {
      const call = (calls[typeof part.index === "number" ? part.index : position] ??= { name: "", arguments: "" })
      if (!isRecord(part.function)) return
      call.name += text(part.function.name)
      const input = part.function.arguments
      call.arguments += isRecord(input) ? JSON.stringify(input) : text(input)
    })
  }
  return { ...reply, ...last, calls: calls.filter(Boolean) }
}

async function* events(response: Response) {
  if (!response.body) return
  if (response.headers.get("content-type")?.includes("application/json")) return yield* event(await response.text())
  const decoder = new TextDecoder()
  let buffer = ""
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true })
    const lines = buffer.split("\n")
    buffer = lines.pop() ?? ""
    yield* lines.flatMap(event)
  }
  yield* event(buffer)
}

function event(line: string) {
  const value = Option.getOrUndefined(Probe.decodeJson(line.replace(/^data:/, "")))
  return isRecord(value) ? [value] : []
}

/** The server's own words, which often name the missing flag, without anything secret they repeat. */
function reason(body: unknown, target: Target) {
  const error = isRecord(body) ? (body.error ?? body) : undefined
  const message = isRecord(error) ? text(error.message) : text(error)
  if (!message) return ""
  return `: ${redact(message, target.secrets).replace(/\s+/g, " ").slice(0, 200)}`
}

/** Hides each secret, and each word that holds one or shares six characters with it, as part of a token does. */
function redact(message: string, secrets: readonly string[]) {
  const known = secrets.filter(Boolean).map((secret) => secret.toLowerCase())
  return secrets
    .filter(Boolean)
    .reduce((result, secret) => result.replaceAll(secret, "***"), message)
    .replace(/[^\s"'`(),;]+/g, (word) => {
      const lower = word.toLowerCase()
      const shared = known.some(
        (secret) =>
          lower.includes(secret) ||
          Array.from({ length: Math.max(0, lower.length - 5) }).some((_, index) =>
            secret.includes(lower.slice(index, index + 6)),
          ),
      )
      return shared ? "***" : word
    })
}

function rate(timings: Record<string, unknown> | undefined, kind: "prompt" | "predicted") {
  const tokens = number(timings?.[`${kind}_n`])
  const ms = number(timings?.[`${kind}_ms`])
  return tokens && ms ? tokens / (ms / 1000) : undefined
}

function defined<T extends Record<string, number | undefined>>(values: T) {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as {
    [K in keyof T]?: number
  }
}

const text = (value: unknown) => (typeof value === "string" ? value : "")
const number = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
