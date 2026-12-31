export * as Probe from "./probe"

import { LocalServer } from "@opencode/util/local-server"
import { isRecord } from "@opencode/util/record"
import { ServedModel } from "@opencode/util/served-model"
import { Option, Schema } from "effect"

// shiftcode: questions to a model server that cost it nothing. No request here loads a model or generates text.

export const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

export type Answer =
  | { readonly type: "answer"; readonly status: number; readonly body: unknown }
  | { readonly type: "failed"; readonly reason: "refused" | "unresolved" | "timeout" | "other"; readonly code: string }

export type Options = { readonly headers?: Record<string, string>; readonly timeout: number }

/** What `GET <baseURL>/models` says about an address. */
export type Listing =
  | {
      readonly type: "ok"
      readonly models: readonly ServedModel.Info[]
      readonly baseURL: string
      /** The configured address has no model list; this one, on the same server, does. */
      readonly moved: boolean
    }
  | { readonly type: "loading" }
  | { readonly type: "status"; readonly status: number }
  | { readonly type: "no-list"; readonly status: number }
  | Extract<Answer, { type: "failed" }>

export async function listing(baseURL: string, options: Options): Promise<Listing> {
  const base = trim(baseURL)
  const answer = await ask(`${base}/models`, options)
  if (answer.type === "failed") return answer
  if (answer.status === 503 && /loading/i.test(JSON.stringify(answer.body) ?? "")) return { type: "loading" }
  if (answer.status === 200 && isList(answer.body))
    return { type: "ok", models: ServedModel.list(answer.body), baseURL: base, moved: false }
  // LM Studio answers 200 with an error for paths it doesn't have.
  if (answer.status !== 200 && answer.status !== 404 && answer.status !== 405)
    return { type: "status", status: answer.status }
  const others = [...new Set([`${base}/v1`, `${new URL(base).origin}/v1`])].filter((other) => other !== base)
  const found = (
    await Promise.all(others.map(async (other) => ({ other, answer: await ask(`${other}/models`, options) })))
  ).find((item) => item.answer.type === "answer" && item.answer.status === 200 && isList(item.answer.body))
  if (found?.answer.type === "answer")
    return { type: "ok", models: ServedModel.list(found.answer.body), baseURL: found.other, moved: true }
  return { type: "no-list", status: answer.status }
}

export type Native = {
  readonly engine: "ollama" | "lmstudio"
  readonly context?: number
  /** Ollama only: the context comes from the model's own `num_ctx`, which the server's setting doesn't change. */
  readonly fixed?: boolean
  readonly tools?: boolean
}

/** What Ollama and LM Studio report in their own APIs and leave out of `/v1/models`. */
export async function native(baseURL: string, ids: readonly string[], options: Options) {
  const root = trim(baseURL).replace(/\/v1$/, "")
  const [running, studio] = await Promise.all([ask(`${root}/api/ps`, options), ask(`${root}/api/v1/models`, options)])
  const loaded = records(running)
  if (loaded)
    return new Map(
      await Promise.all(
        ids.map(async (id): Promise<[string, Native]> => {
          const now = loaded.find((item) =>
            [item.model, item.name].some((name) => name === id || name === `${id}:latest`),
          )
          const show = await ask(`${root}/api/show`, { ...options, body: { model: id } })
          const info = show.type === "answer" && show.status === 200 && isRecord(show.body) ? show.body : {}
          const fixed = count(Number(/^num_ctx\s+(\d+)\s*$/m.exec(String(info.parameters ?? ""))?.[1]))
          return [
            id,
            {
              engine: "ollama",
              // Newer servers resolve their own setting and the model's into `serving_context_length`.
              context: count(now?.context_length) ?? count(info.serving_context_length) ?? fixed,
              fixed: fixed !== undefined,
              ...(Array.isArray(info.capabilities) ? { tools: info.capabilities.includes("tools") } : {}),
            },
          ]
        }),
      ),
    )
  return new Map(
    (records(studio) ?? []).flatMap((item): [string, Native][] => {
      if (typeof item.key !== "string" || !Array.isArray(item.loaded_instances)) return []
      const contexts = item.loaded_instances.flatMap((instance: unknown) => {
        const context =
          isRecord(instance) && isRecord(instance.config) ? count(instance.config.context_length) : undefined
        return context ? [context] : []
      })
      const tools = isRecord(item.capabilities) ? item.capabilities.trained_for_tool_use : undefined
      return [
        [
          item.key,
          {
            engine: "lmstudio",
            ...(contexts.length ? { context: Math.min(...contexts) } : {}),
            ...(typeof tools === "boolean" ? { tools } : {}),
          },
        ],
      ]
    }),
  )
}

/** One request. Redirects are not followed, because they could lead off the local network. */
export async function ask(url: string, options: Options & { readonly body?: unknown }): Promise<Answer> {
  if (!LocalServer.isLocal(url)) throw new Error("The doctor only talks to local servers")
  return fetch(url, {
    method: options.body === undefined ? "GET" : "POST",
    headers: { ...options.headers, ...(options.body === undefined ? {} : { "content-type": "application/json" }) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    redirect: "manual",
    signal: AbortSignal.timeout(options.timeout),
  })
    .then(async (response): Promise<Answer> => {
      const text = await response.text()
      return { type: "answer", status: response.status, body: Option.getOrUndefined(decodeJson(text)) }
    })
    .catch(failure)
}

export function failure(error: unknown): Extract<Answer, { type: "failed" }> {
  const code = isRecord(error) && typeof error.code === "string" ? error.code : ""
  if (isRecord(error) && error.name === "TimeoutError") return { type: "failed", reason: "timeout", code }
  if (code === "ECONNREFUSED" || code === "ConnectionRefused") return { type: "failed", reason: "refused", code }
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return { type: "failed", reason: "unresolved", code }
  return { type: "failed", reason: "other", code: code || "no connection" }
}

/** The address without trailing slashes, query or credentials, which is also safe to print. */
export function trim(baseURL: string) {
  const url = new URL(baseURL)
  return `${url.origin}${url.pathname}`.replace(/\/+$/, "")
}

function isList(body: unknown) {
  // Ollama without models answers `"data": null`.
  return isRecord(body) && (Array.isArray(body.data) || (body.object === "list" && body.data === null))
}

function records(answer: Answer) {
  if (answer.type !== "answer" || answer.status !== 200 || !isRecord(answer.body)) return
  return Array.isArray(answer.body.models) ? answer.body.models.filter(isRecord) : undefined
}

function count(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined
}
