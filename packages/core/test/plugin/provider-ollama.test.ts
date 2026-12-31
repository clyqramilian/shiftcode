import { App } from "@opencode/core/app"
import { Bus } from "@opencode/core/bus"
import { Config } from "@opencode/core/config"
import { Environment } from "@opencode/core/environment/index"
import { Model } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { OllamaPlugin, make } from "@opencode/core/plugin/provider/ollama"
import { ProviderPlugins } from "@opencode/core/plugin/provider"
import { Provider } from "@opencode/core/provider"
import { Document, Event, Info } from "@opencode/schema/config"
import { describe, expect } from "bun:test"
import { Duration, Effect, Layer, Schema } from "effect"
import { eventually } from "../lib/eventually"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(Layer.merge(PluginTestLayer, Config.testLayer()))
const decode = Schema.decodeUnknownSync(Info)
const decodeShowRequest = Schema.decodeUnknownSync(Schema.Struct({ model: Schema.String }))

const addPlugin = Effect.fn(function* (origin: string, interval: Duration.Input = "1 hour") {
  const plugin = yield* Plugin.Service
  const host = yield* PluginHost.make(plugin, "test")
  yield* make(origin, interval).effect(host)
})
const shiftcode = Effect.provideService(App.Service, App.make({ channel: "shiftcode" }))

describe("OllamaPlugin", () => {
  it.live("skips unconfigured default local discovery when the location has no local execution plane", () =>
    Effect.gen(function* () {
      const plugin = yield* Plugin.Service
      const host = yield* PluginHost.make(plugin, "test")
      const providers = yield* Provider.Service
      yield* OllamaPlugin.effect(host).pipe(Effect.provideService(Environment.Service, Environment.bare()))
      yield* Effect.promise(() => Bun.sleep(20))
      expect(yield* providers.get(Provider.ID.make("ollama"))).toBeUndefined()
    }),
  )

  it.live("discovers local completion models and native metadata", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const requests: Array<{ method: string; path: string; model?: string }> = []
        return {
          requests,
          server: Bun.serve({
            port: 0,
            fetch: async (request) => {
              const path = new URL(request.url).pathname
              if (request.method === "GET") {
                requests.push({ method: request.method, path })
                return Response.json({
                  models: [
                    summary("gemma3:4b", "gemma-digest", "gemma3"),
                    summary("unknown-context", "unknown-digest"),
                    summary("nomic-embed", "embed-digest"),
                    summary("removed-model", "removed-digest"),
                  ],
                })
              }
              const body = decodeShowRequest(await request.json())
              requests.push({ method: request.method, path, model: body.model })
              if (body.model === "removed-model") return new Response("Not found", { status: 404 })
              return Response.json(
                body.model === "gemma3:4b"
                  ? {
                      capabilities: ["completion", "tools", "vision"],
                      model_info: { "gemma3.context_length": 131_072 },
                    }
                  : body.model === "unknown-context"
                    ? show({ family: "unknown", capabilities: ["completion"], context: 0 })
                    : show({ family: "nomic-bert", capabilities: ["embedding"], context: 8192 }),
              )
            },
          }),
        }
      }),
      ({ requests, server }) =>
        Effect.gen(function* () {
          const providers = yield* Provider.Service
          const modelState = yield* Model.Service
          const providerID = Provider.ID.make("ollama")
          expect(OllamaPlugin.id).toBe("opencode.provider.ollama")
          expect(ProviderPlugins.map((item) => item.id)).toContain("opencode.provider.ollama")
          yield* addPlugin(server.url.origin)
          const model = yield* eventually(
            modelState.get(providerID, Model.ID.make("gemma3:4b")),
            (item) => item !== undefined,
          )

          expect(yield* providers.get(providerID)).toEqual({
            id: providerID,
            name: "Ollama",
            activation: "enabled",
            package: "@opencode/ai/providers/openai-compatible",
            settings: { baseURL: `${server.url.origin}/v1`, provider: "ollama", apiKey: "" },
          })
          expect(model).toMatchObject({
            modelID: "gemma3:4b",
            name: "gemma3:4b",
            family: "gemma3",
            capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
            limit: { context: 131_072, output: 32_000 },
          })
          expect(yield* modelState.get(providerID, Model.ID.make("unknown-context"))).toMatchObject({
            limit: { context: 200_000, output: 32_000 },
          })
          expect(yield* modelState.get(providerID, Model.ID.make("nomic-embed"))).toBeUndefined()
          expect(requests).toContainEqual({ method: "GET", path: "/api/tags" })
          expect(requests).toContainEqual({ method: "POST", path: "/api/show", model: "gemma3:4b" })
          expect(requests).toContainEqual({ method: "POST", path: "/api/show", model: "nomic-embed" })
          expect(requests).toContainEqual({ method: "POST", path: "/api/show", model: "removed-model" })
        }),
      ({ server }) => Effect.promise(() => server.stop(true)),
    ),
  )

  it.live("refreshes changed digests and retains inventory through transient failures", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const state = { digest: "digest-1", context: 32_768, fail: false }
        const requests = { tags: 0, show: 0 }
        return {
          state,
          requests,
          server: Bun.serve({
            port: 0,
            fetch: async (request) => {
              if (request.method === "GET") {
                requests.tags++
                if (state.fail) return new Response("unavailable", { status: 503 })
                return Response.json({ models: [summary("qwen3:8b", state.digest, "qwen3")] })
              }
              decodeShowRequest(await request.json())
              requests.show++
              return Response.json(
                show({ family: "qwen3", capabilities: ["completion", "tools"], context: state.context }),
              )
            },
          }),
        }
      }),
      ({ state, requests, server }) =>
        Effect.gen(function* () {
          const modelState = yield* Model.Service
          const providerID = Provider.ID.make("ollama")
          const modelID = Model.ID.make("qwen3:8b")
          yield* addPlugin(server.url.origin, "5 millis")
          yield* eventually(modelState.get(providerID, modelID), (model) => model?.limit.context === 32_768)
          yield* eventually(
            Effect.sync(() => requests.tags),
            (count) => count >= 2,
          )
          expect(requests.show).toBe(1)

          state.digest = "digest-2"
          state.context = 65_536
          yield* eventually(modelState.get(providerID, modelID), (model) => model?.limit.context === 65_536)
          expect(requests.show).toBe(2)

          state.fail = true
          yield* Effect.promise(() => Bun.sleep(30))
          expect((yield* modelState.get(providerID, modelID))?.limit.context).toBe(65_536)
        }),
      ({ server }) => Effect.promise(() => server.stop(true)),
    ),
  )

  it.live("reports the context the server serves, never the trained maximum", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const trained = { "qwen35.context_length": 262_144 }
        const shown: Record<string, Record<string, unknown>> = {
          // Ollama 0.40.26, captured from a model whose Modelfile sets num_ctx.
          served: {
            parameters: 'num_ctx                        4096\nstop                           "<|im_end|>"',
            serving_context_length: 8192,
            model_info: trained,
          },
          // Servers before serving_context_length.
          "old-server": { parameters: "temperature 0\nnum_ctx                        16384", model_info: trained },
          "over-trained": { parameters: "num_ctx 65536", model_info: { "qwen35.context_length": 40_960 } },
          loaded: { model_info: trained },
          automatic: { model_info: trained },
          small: { model_info: { "qwen35.context_length": 2048 } },
          cloud: { model_info: trained },
        }
        return Bun.serve({
          port: 0,
          fetch: async (request) => {
            const path = new URL(request.url).pathname
            if (path === "/api/tags")
              return Response.json({
                models: Object.keys(shown).map((name) => ({
                  ...summary(name, `${name}-digest`),
                  ...(name === "cloud" ? { remote_host: "https://ollama.com:443", remote_model: "cloud" } : {}),
                })),
              })
            // Found by digest: a loaded model can go by another name.
            if (path === "/api/ps")
              return Response.json({
                models: [{ name: "alias:latest", digest: "loaded-digest", context_length: 24_576 }],
              })
            const body = decodeShowRequest(await request.json())
            return Response.json({ capabilities: ["completion", "tools"], ...shown[body.model] })
          },
        })
      }),
      (server) =>
        Effect.gen(function* () {
          const modelState = yield* Model.Service
          const providerID = Provider.ID.make("ollama")
          const context = (id: string) =>
            modelState.get(providerID, Model.ID.make(id)).pipe(Effect.map((model) => model?.limit.context))
          yield* addPlugin(server.url.origin).pipe(shiftcode)
          yield* eventually(context("served"), (value) => value !== undefined)
          expect((yield* modelState.get(providerID, Model.ID.make("cloud")))?.canonical).toBe(Provider.ID.make("cloud"))
          expect((yield* modelState.get(providerID, Model.ID.make("served")))?.canonical).toBeUndefined()
          expect(
            yield* Effect.all({
              served: context("served"),
              "old-server": context("old-server"),
              "over-trained": context("over-trained"),
              loaded: context("loaded"),
              automatic: context("automatic"),
              small: context("small"),
              cloud: context("cloud"),
            }),
          ).toEqual({
            served: 8192,
            "old-server": 16_384,
            "over-trained": 40_960,
            loaded: 24_576,
            automatic: 32_768,
            small: 2048,
            cloud: 262_144,
          })
        }),
      (server) => Effect.promise(() => server.stop(true)),
    ),
  )

  it.live("follows the server's context without asking about every model again", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const state = {
          serving: undefined as number | undefined,
          loaded: undefined as number | undefined,
          fail: false,
          showFails: false,
        }
        const requests = { ps: 0, show: 0 }
        return {
          state,
          requests,
          server: Bun.serve({
            port: 0,
            fetch: (request) => {
              const path = new URL(request.url).pathname
              if (state.fail) return new Response("unavailable", { status: 503 })
              if (path === "/api/tags") return Response.json({ models: [summary("qwen3:8b", "digest")] })
              if (path === "/api/ps") {
                requests.ps++
                return Response.json({
                  models: state.loaded ? [{ digest: "digest", context_length: state.loaded }] : [],
                })
              }
              requests.show++
              if (state.showFails) return new Response("starting", { status: 500 })
              return Response.json({
                ...show({ capabilities: ["completion"], context: 262_144 }),
                ...(state.serving ? { serving_context_length: state.serving } : {}),
              })
            },
          }),
        }
      }),
      ({ state, requests, server }) =>
        Effect.gen(function* () {
          const modelState = yield* Model.Service
          const providerID = Provider.ID.make("ollama")
          const context = modelState
            .get(providerID, Model.ID.make("qwen3:8b"))
            .pipe(Effect.map((model) => model?.limit.context))
          const becomes = (expected: number) => eventually(context, (value) => value === expected)
          const polled = Effect.gen(function* () {
            const start = requests.ps
            yield* eventually(
              Effect.sync(() => requests.ps),
              (count) => count >= start + 3,
            )
          })
          const settle = Effect.fnUntraced(function* (loaded: number | undefined) {
            state.loaded = loaded
            yield* polled
            return yield* context
          })
          yield* addPlugin(server.url.origin, "5 millis").pipe(shiftcode)
          yield* becomes(32_768)

          // Another client's own size is not what a request without one gets, whether or not that is known yet.
          expect(yield* settle(2048)).toBe(32_768)
          expect(yield* settle(262_144)).toBe(262_144)
          expect(yield* settle(2048)).toBe(262_144)
          expect(yield* settle(8192)).toBe(262_144)
          expect(yield* settle(undefined)).toBe(262_144)
          // Ollama falls back to a smaller automatic size when the machine runs out of memory.
          expect(yield* settle(32_768)).toBe(32_768)

          // An automatic size is known once the model is loaded, and kept when it unloads.
          state.loaded = 4096
          yield* becomes(4096)
          yield* polled
          const settled = requests.show
          state.loaded = undefined
          yield* polled
          expect(yield* context).toBe(4096)
          expect(requests.show).toBe(settled)

          // Restarted with OLLAMA_CONTEXT_LENGTH between two polls: the loaded size no longer matches.
          state.serving = 65_536
          state.loaded = 65_536
          yield* becomes(65_536)
          yield* polled
          expect(requests.show).toBe(settled + 1)

          // Another client loaded it with its own size, which a request without one doesn't get. Asked once, not per poll.
          state.loaded = 2048
          yield* polled
          expect(yield* context).toBe(65_536)
          expect(requests.show).toBe(settled + 2)

          // A failed poll may be a restart. A model that can't be asked right away stays as it was, and is asked again.
          state.fail = true
          yield* Effect.promise(() => Bun.sleep(30))
          state.serving = 16_384
          state.loaded = undefined
          state.showFails = true
          state.fail = false
          yield* polled
          expect(yield* context).toBe(65_536)
          state.showFails = false
          yield* becomes(16_384)

          // Back to automatic: the size from the old setting says nothing about it.
          state.fail = true
          yield* Effect.promise(() => Bun.sleep(30))
          state.serving = undefined
          state.fail = false
          yield* becomes(32_768)
        }),
      ({ server }) => Effect.promise(() => server.stop(true)),
    ),
  )

  it.live("offers the thinking levels the model takes", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const thinking: Record<string, unknown> = {
          levels: { values: ["low", "medium", "high"], default: "medium" },
          both: { values: [false, true, "max"], default: true },
          toggle: { values: [false, true], default: true },
          unknown: undefined,
          empty: { values: null, default: null },
        }
        return Bun.serve({
          port: 0,
          fetch: async (request) => {
            if (request.method === "GET")
              return Response.json({ models: Object.keys(thinking).map((name) => summary(name, `${name}-digest`)) })
            const body = decodeShowRequest(await request.json())
            return Response.json({ capabilities: ["completion", "thinking"], thinking: thinking[body.model] })
          },
        })
      }),
      (server) =>
        Effect.gen(function* () {
          const modelState = yield* Model.Service
          const variants = (id: string) =>
            modelState
              .get(Provider.ID.make("ollama"), Model.ID.make(id))
              .pipe(Effect.map((model) => model?.variants.map((variant) => String(variant.id))))
          yield* addPlugin(server.url.origin)
          yield* eventually(variants("levels"), (value) => value !== undefined)
          expect(yield* variants("levels")).toEqual(["low", "medium", "high"])
          expect(yield* variants("both")).toEqual(["none", "max"])
          expect(yield* variants("toggle")).toEqual(["none"])
          expect(yield* variants("unknown")).toEqual([])
          expect(yield* variants("empty")).toEqual([])
          expect(
            (yield* modelState.get(Provider.ID.make("ollama"), Model.ID.make("toggle")))?.variants[0]?.settings,
          ).toEqual({ reasoningEffort: "none" })
        }),
      (server) => Effect.promise(() => server.stop(true)),
    ),
  )

  it.live(
    "reloads layered endpoint and bearer authentication settings",
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          const requests: Array<{ authorization: string | null; method: string; path: string }> = []
          return {
            requests,
            initial: Bun.serve({
              port: 0,
              fetch: async (request) => {
                if (request.method === "GET")
                  return Response.json({ models: [summary("initial-model", "initial-digest")] })
                decodeShowRequest(await request.json())
                return Response.json(show({ capabilities: ["completion"], context: 4096 }))
              },
            }),
            configured: Bun.serve({
              port: 0,
              fetch: async (request) => {
                requests.push({
                  authorization: request.headers.get("authorization"),
                  method: request.method,
                  path: new URL(request.url).pathname,
                })
                if (request.method === "GET")
                  return Response.json({ models: [summary("configured-model", "configured-digest")] })
                decodeShowRequest(await request.json())
                return Response.json(show({ capabilities: ["completion", "vision"], context: 65_536 }))
              },
            }),
          }
        }),
        ({ requests, initial, configured }) =>
          Effect.gen(function* () {
            const bus = yield* Bus.Service
            const providers = yield* Provider.Service
            const modelState = yield* Model.Service
            const config = yield* Config.Test
            const providerID = Provider.ID.make("ollama")
            yield* addPlugin(initial.url.origin)
            yield* eventually(
              modelState.get(providerID, Model.ID.make("initial-model")),
              (model) => model !== undefined,
            )

            const baseURL = `${configured.url.origin}/proxy/v1`
            yield* config.setEntries([configuration({ baseURL, apiKey: "old" }), configuration({ apiKey: "secret" })])
            yield* bus.publish(Event.Updated, {})
            yield* eventually(
              modelState.get(providerID, Model.ID.make("configured-model")),
              (model) => model !== undefined,
            )
            expect(requests).toContainEqual({ authorization: "Bearer secret", method: "GET", path: "/proxy/api/tags" })
            expect(requests).toContainEqual({ authorization: "Bearer secret", method: "POST", path: "/proxy/api/show" })
            expect(yield* modelState.get(providerID, Model.ID.make("initial-model"))).toBeUndefined()
            expect((yield* providers.get(providerID))?.settings).toEqual({
              baseURL,
              provider: "ollama",
              apiKey: "secret",
            })

            requests.splice(0)
            yield* config.setEntries([configuration({ baseURL, apiKey: "secret" }), configuration({ apiKey: null })])
            yield* bus.publish(Event.Updated, {})
            yield* eventually(providers.get(providerID), (provider) => provider?.settings?.apiKey === "")
            expect(requests).toContainEqual({ authorization: null, method: "GET", path: "/proxy/api/tags" })
            expect(requests).toContainEqual({ authorization: null, method: "POST", path: "/proxy/api/show" })

            requests.splice(0)
            const apiBaseURL = `${configured.url.origin}/proxy/api`
            yield* config.setEntries([configuration({ baseURL: apiBaseURL, apiKey: "api-secret" })])
            yield* bus.publish(Event.Updated, {})
            yield* eventually(providers.get(providerID), (provider) => provider?.settings?.baseURL === apiBaseURL)
            expect(requests).toContainEqual({
              authorization: "Bearer api-secret",
              method: "GET",
              path: "/proxy/api/tags",
            })
            expect(requests).toContainEqual({
              authorization: "Bearer api-secret",
              method: "POST",
              path: "/proxy/api/show",
            })
          }),
        ({ initial, configured }) => Effect.promise(() => Promise.all([initial.stop(true), configured.stop(true)])),
      ),
    10_000,
  )
})

function summary(model: string, digest: string, family = "llama") {
  return {
    name: model,
    model,
    modified_at: "2026-01-01T00:00:00Z",
    size: 1_000_000,
    digest,
    details: {
      format: "gguf",
      family,
      families: [family],
      parameter_size: "8B",
      quantization_level: "Q4_K_M",
    },
  }
}

function show(input: { family?: string; capabilities: string[]; context: number }) {
  const family = input.family ?? "llama"
  return {
    parameters: "temperature 0.7",
    details: {
      parent_model: "",
      format: "gguf",
      family,
      families: [family],
      parameter_size: "8B",
      quantization_level: "Q4_K_M",
    },
    capabilities: input.capabilities,
    model_info: {
      "general.architecture": family,
      [`${family}.context_length`]: input.context,
    },
  }
}

function configuration(settings: Record<string, string | null>) {
  return new Document({
    type: "document",
    info: decode({ providers: { ollama: { settings } } }),
  })
}
