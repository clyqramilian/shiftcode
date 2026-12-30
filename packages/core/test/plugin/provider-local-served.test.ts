import { App } from "@opencode/core/app"
import { Bus } from "@opencode/core/bus"
import { Config } from "@opencode/core/config"
import { ConfigProviderPlugin } from "@opencode/core/config/plugin/provider"
import { Model } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { ShiftCodeServed } from "@opencode/core/plugin/shiftcode-served"
import { Provider } from "@opencode/core/provider"
import { Document, Event, Info } from "@opencode/schema/config"
import { TuiEvent } from "@opencode/schema/tui-event"
import { describe, expect } from "bun:test"
import os from "node:os"
import { Effect, Layer, Logger, Schema, Stream } from "effect"
import { eventually } from "../lib/eventually"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(Layer.merge(PluginTestLayer, Config.testLayer()))
const decode = Schema.decodeUnknownSync(Info)
const document = (providers: Record<string, unknown>) => new Document({ type: "document", info: decode({ providers }) })
const app = (channel: string) => Effect.provideService(App.Service, App.make({ channel }))
const compatible = "@opencode/ai/providers/openai-compatible"

const splash = (context: number) => ({
  id: "glimmer",
  owned_by: "splash",
  max_model_len: context,
  context_length: context,
  input_modalities: ["text", "image", "pdf"],
  reasoning: { thinks: true, efforts: ["low", "high"], default: "low" },
})

const serve = Effect.fnUntraced(function* (models: () => readonly unknown[] | Response) {
  const requests: Array<{ path: string; authorization: string | null; tenant: string | null }> = []
  const server = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        port: 0,
        fetch: (request) => {
          requests.push({
            path: new URL(request.url).pathname,
            authorization: request.headers.get("authorization"),
            tenant: request.headers.get("x-tenant"),
          })
          const data = models()
          return data instanceof Response ? data : Response.json({ object: "list", data })
        },
      }),
    ),
    (server) => Effect.promise(() => server.stop(true)),
  )
  const port = server.port
  if (port === undefined) return yield* Effect.die("no port")
  return { port, requests }
})

const polled = Effect.fnUntraced(function* (requests: readonly unknown[]) {
  const start = requests.length
  yield* eventually(
    Effect.sync(() => requests.length),
    (count) => count >= start + 3,
  )
})

describe("servers on default ports", () => {
  const add = Effect.fnUntraced(function* (channel: string, ...input: Parameters<typeof ShiftCodeServed.discovery>) {
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    yield* ShiftCodeServed.discovery(...input)
      .effect(host)
      .pipe(app(channel))
  })

  it.live("lists any model whose server says how much context it serves", () =>
    Effect.gen(function* () {
      const server = yield* serve(() => [
        splash(131_072),
        // llama-server.
        { id: "gemma.gguf", owned_by: "llamacpp", meta: { n_ctx: 16_384, n_ctx_train: 262_144 } },
        { id: "not-loaded.gguf", owned_by: "llamacpp", meta: { n_ctx_train: 262_144 } },
        { id: "found-elsewhere", owned_by: "vllm", max_model_len: 4096 },
      ])
      const providers = yield* Provider.Service
      const models = yield* Model.Service
      const providerID = Provider.ID.make(`local-${server.port}`)
      const get = (id: string) => models.get(providerID, Model.ID.make(id))
      yield* add("shiftcode", server.port, { covered: new Set(["vllm"]) })
      expect(yield* eventually(get("glimmer"), (model) => model !== undefined)).toMatchObject({
        capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
        limit: { context: 131_072 },
        variants: [
          { id: "low", settings: { reasoningEffort: "low" } },
          { id: "high", settings: { reasoningEffort: "high" } },
        ],
      })
      expect(yield* get("gemma.gguf")).toMatchObject({ limit: { context: 16_384 }, variants: [] })
      expect(yield* get("not-loaded.gguf")).toBeUndefined()
      expect(yield* get("found-elsewhere")).toBeUndefined()
      expect(yield* providers.get(providerID)).toMatchObject({
        name: `Local server (port ${server.port})`,
        settings: { baseURL: `http://127.0.0.1:${server.port}/v1` },
      })
    }),
  )

  it.live("drops the models when another program takes the port, not when the server is down", () =>
    Effect.gen(function* () {
      const state = { response: undefined as (() => Response) | undefined }
      const server = yield* serve(() => state.response?.() ?? [splash(8192)])
      const models = yield* Model.Service
      const model = models.get(Provider.ID.make(`local-${server.port}`), Model.ID.make("glimmer"))
      yield* add("shiftcode", server.port, { interval: "5 millis" })
      const listed = eventually(model, (item) => item !== undefined)
      yield* listed
      state.response = () => new Response("starting", { status: 503 })
      yield* polled(server.requests)
      expect(yield* model).toBeDefined()
      const page = (status: number) =>
        new Response("<html></html>", { status, headers: { "content-type": "text/html" } })
      for (const response of [() => page(200), () => page(404), () => Response.json({ hello: "world" })]) {
        state.response = response
        yield* eventually(model, (item) => item === undefined)
        state.response = undefined
        yield* listed
      }
    }),
  )

  it.live("marks every model of a gateway to cloud providers", () =>
    Effect.gen(function* () {
      const engine = yield* serve(() => [{ ...splash(8192), id: "openai/gpt-oss-20b" }])
      const gateway = yield* serve(() => [
        { id: "anthropic/claude-sonnet", context_length: 200_000, supported_parameters: ["tools"] },
        { id: "qwen3-coder", context_length: 262_144 },
      ])
      const models = yield* Model.Service
      yield* add("shiftcode", engine.port)
      yield* add("shiftcode", gateway.port)
      const canonical = (port: number, id: string) =>
        eventually(models.get(Provider.ID.make(`local-${port}`), Model.ID.make(id)), (item) => item !== undefined).pipe(
          Effect.map((item) => item?.canonical),
        )
      expect(yield* canonical(engine.port, "openai/gpt-oss-20b")).toBeUndefined()
      expect(yield* canonical(gateway.port, "anthropic/claude-sonnet")).toBe(Provider.ID.make("cloud"))
      expect(yield* canonical(gateway.port, "qwen3-coder")).toBe(Provider.ID.make("cloud"))
    }),
  )

  it.live("asks nothing outside ShiftCode builds", () =>
    Effect.gen(function* () {
      const server = yield* serve(() => [splash(8192)])
      yield* add("latest", server.port, { interval: "5 millis" })
      yield* Effect.promise(() => Bun.sleep(30))
      expect(server.requests).toEqual([])
    }),
  )

  it.live("does not list a server a configured provider already uses, however it spells this machine", () =>
    Effect.gen(function* () {
      const server = yield* serve(() => [splash(8192)])
      const bus = yield* Bus.Service
      const config = yield* Config.Test
      const providers = yield* Provider.Service
      const providerID = Provider.ID.make(`local-${server.port}`)
      yield* add("shiftcode", server.port, { interval: "5 millis" })
      const change = Effect.fnUntraced(function* (settings: Record<string, string>, id = "splash") {
        yield* config.setEntries([document({ [id]: { settings } })])
        yield* bus.publish(Event.Updated, {})
      })
      const listed = eventually(providers.get(providerID), (provider) => provider !== undefined)
      yield* listed
      for (const host of ["localhost", "127.0.0.1", "[::1]", os.hostname()]) {
        yield* change({ baseURL: `http://${host}:${server.port}/v1` })
        yield* eventually(providers.get(providerID), (provider) => provider === undefined)
        yield* change({ baseURL: `http://${host}:1/v1` })
        yield* listed
      }
      // Another machine's port is another server, and settings for the provider itself don't hide it.
      yield* change({ baseURL: `http://192.168.1.9:${server.port}/v1` })
      yield* polled(server.requests)
      yield* listed
      yield* change({ apiKey: "secret" }, providerID)
      yield* eventually(
        Effect.sync(() => server.requests.at(-1)?.authorization),
        (authorization) => authorization === "Bearer secret",
      )
      yield* listed
    }),
  )
})

describe("configured local servers", () => {
  const add = Effect.fnUntraced(function* (channel = "shiftcode") {
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    yield* ConfigProviderPlugin.Plugin.effect(host)
    yield* ShiftCodeServed.makeLimits("5 millis").effect(host).pipe(app(channel))
  })

  it.live("fill in what the user left out, asking with the provider's own key and headers", () =>
    Effect.gen(function* () {
      const server = yield* serve(() => [splash(65_536)])
      const config = yield* Config.Test
      const models = yield* Model.Service
      const model = (id: string) => models.get(Provider.ID.make("splash"), Model.ID.make(id))
      yield* config.setEntries([
        document({
          splash: {
            package: compatible,
            settings: { baseURL: `http://localhost:${server.port}/v1/`, apiKey: "secret" },
            headers: { "X-Tenant": "acme" },
            models: {
              glimmer: { limit: { output: 4096 } },
              alias: { modelID: "glimmer", capabilities: { input: ["text"] }, variants: [{ id: "deep" }] },
              small: { modelID: "glimmer", limit: { context: 8192 } },
              other: {},
            },
          },
        }),
      ])
      yield* add()
      yield* eventually(model("glimmer"), (item) => item?.limit.context === 65_536)
      expect(yield* model("glimmer")).toMatchObject({
        limit: { context: 65_536, output: 4096 },
        capabilities: { tools: true, input: ["text", "image"] },
        variants: [
          { id: "low", settings: { reasoningEffort: "low" } },
          { id: "high", settings: { reasoningEffort: "high" } },
        ],
      })
      const alias = yield* model("alias")
      expect(alias).toMatchObject({ limit: { context: 65_536 }, capabilities: { input: ["text"] } })
      expect(alias?.variants.map((variant) => String(variant.id))).toEqual(["deep"])
      expect((yield* model("small"))?.limit.context).toBe(8192)
      // The server doesn't list it, so nothing is known about it.
      expect((yield* model("other"))?.limit.context).toBe(200_000)
      expect(server.requests[0]).toEqual({ path: "/v1/models", authorization: "Bearer secret", tenant: "acme" })
    }),
  )

  it.live("don't send the provider's headers to another host", () =>
    Effect.gen(function* () {
      const other = yield* serve(() => [splash(65_536)])
      const server = yield* serve(() => Response.redirect(`http://127.0.0.1:${other.port}/v1/models`, 302))
      const config = yield* Config.Test
      yield* config.setEntries([
        document({
          splash: {
            package: compatible,
            settings: { baseURL: `http://localhost:${server.port}/v1` },
            headers: { "X-Tenant": "acme" },
            models: { glimmer: {} },
          },
        }),
      ])
      yield* add()
      yield* polled(server.requests)
      expect(other.requests).toEqual([])
    }),
  )

  it.live("report a context above the served one once, and keep it", () =>
    Effect.gen(function* () {
      const server = yield* serve(() => [splash(32_768)])
      const config = yield* Config.Test
      const bus = yield* Bus.Service
      const models = yield* Model.Service
      yield* config.setEntries([
        document({
          splash: {
            package: compatible,
            settings: { baseURL: `http://127.0.0.1:${server.port}/v1` },
            models: { glimmer: { limit: { context: 262_144 } } },
          },
        }),
      ])
      const toasts: string[] = []
      const warnings: unknown[] = []
      yield* bus.subscribe(TuiEvent.ToastShow).pipe(
        Stream.runForEach((event) => Effect.sync(() => toasts.push(event.data.message))),
        Effect.forkScoped({ startImmediately: true }),
      )
      yield* add().pipe(
        Effect.provide(
          Logger.layer([
            Logger.make((entry) => {
              if (entry.logLevel === "Warn") warnings.push(entry.message)
            }),
          ]),
        ),
      )
      yield* eventually(
        Effect.sync(() => toasts.length),
        (count) => count > 0,
      )
      yield* polled(server.requests)
      expect(toasts).toEqual([
        "splash/glimmer is configured with a context of 262,144 tokens, but the server serves 32,768. " +
          "Lower limit.context, or start the server with more.",
      ])
      expect(warnings).toHaveLength(1)
      expect((yield* models.get(Provider.ID.make("splash"), Model.ID.make("glimmer")))?.limit.context).toBe(262_144)
    }),
  )

  it.live("are left alone when they are cloud APIs, and outside ShiftCode builds", () =>
    Effect.gen(function* () {
      const server = yield* serve(() => [splash(8192)])
      const config = yield* Config.Test
      const provider = (baseURL: string) => ({
        package: compatible,
        settings: { baseURL },
        models: { glimmer: {} },
      })
      yield* config.setEntries([document({ local: provider(`http://127.0.0.1:${server.port}/v1`) })])
      yield* add("latest")
      yield* Effect.promise(() => Bun.sleep(30))
      expect(server.requests).toEqual([])
      // The harness fails the test on any request that leaves the machine.
      yield* config.setEntries([document({ cloud: provider("https://api.example.com/v1") })])
      yield* add()
      yield* Effect.promise(() => Bun.sleep(30))
    }),
  )
})
