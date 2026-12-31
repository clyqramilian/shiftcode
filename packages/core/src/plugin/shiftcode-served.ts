export * as ShiftCodeServed from "./shiftcode-served.js"

// shiftcode: what a local server really serves. Model servers without a plugin of their own are found on the ports they
// use by default, and configured ones are asked for the limits and capabilities the user left out. Active only in
// ShiftCode builds.

import { define } from "@opencode/plugin/effect/plugin"
import type { Document, Entry } from "@opencode/schema/config"
import { TuiEvent } from "@opencode/schema/tui-event"
import { LocalServer } from "@opencode/util/local-server"
import { ServedModel } from "@opencode/util/served-model"
import { Duration, Effect, FiberHandle, Option, Schema } from "effect"
import { FetchHttpClient, HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http"
import os from "node:os"
import { isDeepStrictEqual } from "node:util"
import { App } from "../app.js"
import { Bus } from "../bus.js"
import { Config } from "../config.js"
import { ConfigEntryObserver } from "../config/plugin/entry-observer.js"
import { Identity } from "../identity.js"
import { Provider } from "../provider.js"
import { SharedCache } from "../shared-cache.js"
import { Variant } from "../variant.js"
import type { PluginInternal } from "./internal.js"
import { configuredAPIKey, foldProvider, foldSettings } from "./provider/configured.js"
import { chatAuth, fingerprint } from "./provider/gateway.js"
import { createLocalProviderPlugin } from "./provider/local.js"
import { owners } from "./provider/vllm.js"

const INTERVAL = Duration.seconds(30)

/** An OpenAI-compatible server on one port of this machine. `covered` are the `owned_by` another plugin finds there. */
export function discovery(
  port: number,
  options: { readonly covered?: ReadonlySet<string>; readonly interval?: Duration.Input } = {},
) {
  const providerID = `local-${port}`
  const plugin = createLocalProviderPlugin({
    id: `shiftcode.provider.${providerID}`,
    providerID,
    name: `Local server (port ${port})`,
    origin: `http://127.0.0.1:${port}`,
    // A server the user configured under another name would be listed twice.
    skip: (entries) =>
      providerIDs(entries).some(
        (id) => id !== providerID && isPort(foldSettings(entries, id, undefined)?.baseURL, port),
      ),
    discover: (client) =>
      client.getJson("/v1/models", Schema.Unknown).pipe(
        Effect.map(ServedModel.list),
        // Another program that has taken the port ends the last server's models. One that is down or busy keeps them.
        Effect.catch((error) => (answered(error) ? Effect.succeed([]) : Effect.fail(error))),
        // Anything can listen on these ports. Only a model server says how much context it serves.
        Effect.map((models) =>
          models
            .filter((model) => model.context !== undefined && !options.covered?.has(model.ownedBy ?? ""))
            // A gateway's other models are as remote as the ones that show it is one.
            .map((model) => ({ ...model, cloud: models.some((item) => item.cloud) })),
        ),
      ),
    model: (item) => ({
      id: item.id,
      context: item.context,
      vision: item.input?.includes("image"),
      // Servers rarely say. A coding agent can't do anything with a model that has no tools.
      tools: item.tools ?? true,
      efforts: item.efforts,
      cloud: item.cloud,
    }),
  })(undefined, options.interval ?? INTERVAL)
  return define({
    id: plugin.id,
    effect: Effect.fn("ShiftCodeServed.discovery")(function* (ctx) {
      if (!App.shiftcode(yield* App.Service)) return
      yield* plugin.effect(ctx)
    }),
  } satisfies PluginInternal.InternalPlugin)
}

/** llama-server and others use 8080; Splash, SGLang and others use 8000, where vLLM has its own plugin. */
export const Port8080 = discovery(8080)
export const Port8000 = discovery(8000, { covered: owners })

type ModelConfig = NonNullable<NonNullable<Document["info"]["providers"]>[string]["models"]>[string]
type Served = { readonly url: string; readonly models: readonly ServedModel.Info[] }

/**
 * Asks each configured local server what it serves, and fills in only what the user left out. A configured context above
 * the served one is reported once and kept: the server may be about to restart with a larger one.
 */
export const makeLimits = (interval: Duration.Input = INTERVAL) =>
  define({
    id: "shiftcode.served-limits",
    effect: Effect.fn("ShiftCodeServed.Limits")(function* (ctx) {
      if (!App.shiftcode(yield* App.Service)) return
      const config = yield* Config.Service
      const bus = yield* Bus.Service
      const identities = yield* Identity.Service
      const cache = yield* SharedCache.Service
      const http = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
      const state = { served: new Map<string, Served>() }
      const warned = new Set<string>()

      const probe = Effect.fnUntraced(function* (target: ReturnType<typeof targets>[number]) {
        const auth = yield* chatAuth(ctx, identities, target)
        return yield* cache.get({
          key: ["served-model", target.url, auth.secret, fingerprint(JSON.stringify(target.headers))].join(":"),
          interval,
          // A server that isn't running is normal, so it is an answer rather than a failure to retry and log.
          load: http
            .execute(
              HttpClientRequest.get(target.url).pipe(
                HttpClientRequest.acceptJson,
                HttpClientRequest.setHeaders(auth.headers),
              ),
            )
            .pipe(
              Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Unknown)),
              // The provider's own headers can hold a key, which another host must not get.
              Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
              Effect.timeout("15 seconds"),
              Effect.map(ServedModel.list),
              Effect.option,
            ),
        })
      })

      const refresh = Effect.fn("ShiftCodeServed.refresh")(function* () {
        const entries = yield* config.entries()
        const found = yield* Effect.forEach(
          targets(entries),
          Effect.fnUntraced(function* (target) {
            const models = Option.getOrUndefined(yield* probe(target).pipe(Effect.orElseSucceed(Option.none)))
            const last = state.served.get(target.providerID)
            if (models) return [[target.providerID, { url: target.url, models }] as const]
            // What it last served stays while it restarts, as discovered models do.
            return last?.url === target.url ? [[target.providerID, last] as const] : []
          }),
          { concurrency: "unbounded" },
        )
        const next = new Map(found.flat())
        if (!isDeepStrictEqual(next, state.served)) {
          state.served = next
          yield* ctx.model.reload()
        }
        for (const message of tooLarge(entries, next)) {
          if (warned.has(message)) continue
          warned.add(message)
          yield* Effect.logWarning(message)
          yield* bus.publish(TuiEvent.ToastShow, { message, variant: "warning", duration: 15_000 })
        }
      })

      const loading = yield* FiberHandle.make<void, never>()
      // The new settings apply at once; what the server says about them may take a while.
      const loaded = yield* ConfigEntryObserver.observe(
        config,
        ctx.event,
        ctx.model.reload().pipe(Effect.andThen(FiberHandle.run(loading, refresh())), Effect.asVoid),
      )

      yield* ctx.model.transform((models) => {
        for (const [providerID, served] of state.served)
          for (const [id, items] of configuredModels(loaded.entries, providerID)) {
            const current = models.get(providerID, id)
            const info = served.models.find((model) => model.id === (current?.modelID ?? id))
            if (!current || !info) continue
            models.update(providerID, id, (model) => {
              if (info.context && !items.some((item) => item.limit?.context !== undefined))
                model.limit.context = info.context
              if (info.input && !items.some((item) => item.capabilities?.input))
                model.capabilities.input = ["text", ...(info.input.includes("image") ? ["image"] : [])]
              if (info.tools !== undefined && !items.some((item) => item.capabilities?.tools !== undefined))
                model.capabilities.tools = info.tools
              if (info.efforts && !items.some((item) => item.variants ?? item.capabilities?.reasoning))
                model.variants = [
                  ...Variant.resolve(
                    { ...model, package: model.package ?? models.provider.get(providerID)?.provider.package },
                    Variant.supports({ supported: true, effort: info.efforts }),
                  ),
                ]
            })
          }
      })

      yield* FiberHandle.run(loading, refresh())
      yield* Effect.sleep(interval).pipe(
        Effect.andThen(FiberHandle.run(loading, refresh(), { onlyIfMissing: true })),
        Effect.forever,
        Effect.forkScoped,
      )
    }),
  } satisfies PluginInternal.InternalPlugin)

export const Limits = makeLimits()

/** The configured local servers with an OpenAI-compatible API and models of their own, and how chat reaches them. */
function targets(entries: readonly Entry[]) {
  return providerIDs(entries).flatMap((id) => {
    const folded = foldProvider(entries, id)
    const baseURL = folded.settings?.baseURL
    if (typeof baseURL !== "string" || !LocalServer.isLocal(baseURL)) return []
    // Without a package it is one of the discovered providers, all of which are compatible.
    if (folded.package && !Provider.packageName(folded.package)?.endsWith("/openai-compatible")) return []
    if (configuredModels(entries, id).size === 0) return []
    return [
      {
        providerID: id,
        integrationID: id,
        url: `${baseURL.replace(/\/+$/, "")}/models`,
        identity: folded.identity,
        headers: folded.headers ?? {},
        apiKey: folded.env.map((name) => process.env[name]).find(Boolean) ?? configuredAPIKey(folded.settings),
      },
    ]
  })
}

function tooLarge(entries: readonly Entry[], served: ReadonlyMap<string, Served>) {
  return [...served].flatMap(([providerID, server]) =>
    [...configuredModels(entries, providerID)].flatMap(([id, items]) => {
      const context = items.findLast((item) => item.limit?.context !== undefined)?.limit?.context
      const modelID = items.findLast((item) => item.modelID !== undefined)?.modelID ?? id
      const limit = server.models.find((model) => model.id === modelID)?.context
      if (context === undefined || limit === undefined || context <= limit) return []
      return [
        `${providerID}/${id} is configured with a context of ${context.toLocaleString("en-US")} tokens, but the server ` +
          `serves ${limit.toLocaleString("en-US")}. Lower limit.context, or start the server with more.`,
      ]
    }),
  )
}

function providerIDs(entries: readonly Entry[]) {
  return [...new Set(documents(entries).flatMap((entry) => Object.keys(entry.info.providers ?? {})))]
}

/** Every document's settings for each of a provider's models, first to last. */
function configuredModels(entries: readonly Entry[], providerID: string) {
  return documents(entries).reduce((models, entry) => {
    for (const [id, item] of Object.entries(entry.info.providers?.[providerID]?.models ?? {}))
      models.set(id, [...(models.get(id) ?? []), item])
    return models
  }, new Map<string, ModelConfig[]>())
}

function documents(entries: readonly Entry[]) {
  return entries.filter((entry): entry is Document => entry.type === "document")
}

const LOOPBACK = new Set(["localhost", "[::1]", "0.0.0.0"])

/** Whether a base URL is this port of this machine, however the machine is spelled. */
function isPort(baseURL: unknown, port: number) {
  if (typeof baseURL !== "string" || !URL.canParse(baseURL)) return false
  const url = new URL(baseURL)
  const actual = Number(url.port || (url.protocol === "https:" ? 443 : 80))
  return actual === port && (LOOPBACK.has(url.hostname) || url.hostname.startsWith("127.") || isOwn(url.hostname))
}

/** Whether a host is this machine's name or one of its network addresses. */
function isOwn(host: string) {
  if (host === os.hostname().toLowerCase()) return true
  const address = host.replace(/^\[|\]$/g, "")
  return Object.values(os.networkInterfaces()).some((items) => items?.some((item) => item.address === address))
}

/** Whether something other than a model server answered: anything but a failed connection, a timeout or a 5xx. */
function answered(error: unknown) {
  if (!HttpClientError.isHttpClientError(error)) return Schema.isSchemaError(error)
  if (error.reason._tag === "StatusCodeError") return error.reason.response.status < 500
  return error.reason._tag === "DecodeError" || error.reason._tag === "EmptyBodyError"
}
