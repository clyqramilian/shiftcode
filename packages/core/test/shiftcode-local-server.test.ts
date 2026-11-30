import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { AISDK } from "@opencode/core/aisdk"
import { AISDKNative } from "@opencode/core/aisdk-native"
import { App } from "@opencode/core/app"
import { Integration } from "@opencode/core/integration"
import { LocalServer } from "@opencode/core/local-server"
import { ID, Info, Model } from "@opencode/core/model"
import { ModelResolver } from "@opencode/core/model-resolver"
import { Provider } from "@opencode/core/provider"
import { Npm } from "@opencode/util/npm"
import { it } from "./lib/effect"

const providerID = Provider.ID.make("moeshift")

function model(input: {
  readonly npm?: string
  readonly settings: Record<string, unknown>
  readonly body?: Record<string, unknown>
}) {
  const info: Model.MutableInfo = {
    id: ID.make("mock"),
    modelID: ID.make("mock"),
    providerID,
    name: "Mock",
    package: Provider.aisdk(input.npm ?? "@ai-sdk/openai-compatible"),
    settings: input.settings,
    headers: {},
    body: input.body,
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    variants: [],
    time: { released: 0 },
    cost: [],
    status: "active",
    enabled: true,
    limit: { context: 65_536, output: 8_192 },
  }
  AISDKNative.rewrite(info, {
    builtins: Provider.builtinPackages,
    specifier: info.package,
    providerID,
    modelID: info.modelID,
  })
  return Info.make(info)
}

const unused = () => Effect.die("unused")

/** Resolves `selected` as the model resolver does for a session, with or without a release App. */
const resolve = (selected: Info, app?: App.Info) => {
  const provider = Provider.Info.make({
    ...Provider.Info.empty(providerID),
    // Like a configured provider without a key, so requests go out without auth.
    activation: "enabled",
    package: selected.package ?? "",
    settings: selected.settings,
  })
  const dependencies = Layer.mergeAll(
    Layer.mock(Provider.Service, { get: () => Effect.succeed(provider) }),
    Layer.mock(Model.Service, { get: () => Effect.succeed(selected) }),
    Layer.mock(Integration.Service, {
      revision: () => 0,
      connection: {
        active: () => Effect.undefined,
        resolve: unused,
        key: unused,
        external: unused,
        activate: unused,
        update: unused,
        remove: unused,
        status: unused,
      },
      oauth: { connect: unused, status: unused, complete: unused, cancel: unused },
      command: { connect: unused, status: unused, cancel: unused },
    }),
    Layer.mock(Npm.Service, { add: unused, which: unused }),
    Layer.mock(AISDK.Service, { hook: { sdk: unused, language: unused }, model: unused }),
  )
  const layer = ModelResolver.layer.pipe(
    Layer.provide(app ? Layer.mergeAll(dependencies, Layer.succeed(App.Service, app)) : dependencies),
  )
  return Effect.gen(function* () {
    const resolver = yield* ModelResolver.Service
    const resolved = yield* resolver.resolveModel(selected)
    const timeout = resolved.model.options?.timeout
    return { timeout: typeof timeout === "object" ? timeout : undefined }
  }).pipe(Effect.provide(layer))
}

const release = App.make({ channel: "shiftcode" })
const loopback = { baseURL: "http://127.0.0.1:8080/v1" }

describe("shiftcode local servers", () => {
  it.effect("release builds wait for a loopback server's headers", () =>
    Effect.gen(function* () {
      const result = yield* resolve(model({ settings: loopback }), release)
      expect(result.timeout?.headers).toBe(false)
    }),
  )

  it.effect("opencode's defaults stay for dev builds and for servers on other hosts", () =>
    Effect.gen(function* () {
      const dev = yield* resolve(model({ settings: loopback }), App.make({ channel: "dev" }))
      expect(dev.timeout?.headers).toBe(Provider.DEFAULT_TIMEOUT_MS)

      const remote = yield* resolve(model({ settings: { baseURL: "http://192.168.1.20:8080/v1" } }), release)
      expect(remote.timeout?.headers).toBe(Provider.DEFAULT_TIMEOUT_MS)

      const alone = yield* resolve(model({ settings: loopback }))
      expect(alone.timeout?.headers).toBe(Provider.DEFAULT_TIMEOUT_MS)
    }),
  )

  it.effect("an explicit headerTimeout wins", () =>
    Effect.gen(function* () {
      const timed = yield* resolve(model({ settings: { ...loopback, headerTimeout: 60_000 } }), release)
      expect(timed.timeout?.headers).toBe(60_000)
    }),
  )

  it.effect("every loopback provider loses the header limit", () =>
    Effect.gen(function* () {
      const anthropic = yield* resolve(
        model({ npm: "@ai-sdk/anthropic", settings: { baseURL: "http://localhost:8080/v1" } }),
        release,
      )
      expect(anthropic.timeout?.headers).toBe(false)
    }),
  )

  it.effect("recognizes loopback hosts only", () =>
    Effect.sync(() => {
      expect(LocalServer.isLoopback("http://127.0.0.1:8080/v1")).toBe(true)
      expect(LocalServer.isLoopback("http://localhost:1234/v1")).toBe(true)
      expect(LocalServer.isLoopback("http://[::1]:8080/v1")).toBe(true)
      expect(LocalServer.isLoopback("http://127.0.0.2:8080/v1")).toBe(false)
      expect(LocalServer.isLoopback("http://localhost.example.com/v1")).toBe(false)
      expect(LocalServer.isLoopback("https://api.example.com/v1")).toBe(false)
      expect(LocalServer.isLoopback("http://${HOST}/v1")).toBe(false)
      expect(LocalServer.isLoopback(undefined)).toBe(false)
    }),
  )
})
