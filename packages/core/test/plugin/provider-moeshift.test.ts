import path from "path"
import { App } from "@opencode/core/app"
import { Config } from "@opencode/core/config"
import { ConfigProviderPlugin } from "@opencode/core/config/plugin/provider"
import { Model } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { ProviderPlugins } from "@opencode/core/plugin/provider"
import { make } from "@opencode/core/plugin/provider/moeshift"
import { Provider } from "@opencode/core/provider"
import { Document, Info } from "@opencode/schema/config"
import { describe, expect } from "bun:test"
import { Effect, Layer, Logger, Schema } from "effect"
import { TestClock } from "effect/testing"
import { tmpdirScoped } from "../fixture/tmpdir"
import { eventually } from "../lib/eventually"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(Layer.merge(PluginTestLayer, Config.testLayer()))
const providerID = Provider.ID.make("moeshift")
// A shiftcode release build; tests otherwise run on another channel.
const release = App.make({ channel: "shiftcode" })

const addPlugin = Effect.fn(function* (file: string, app = release, platform?: NodeJS.Platform) {
  const plugin = yield* Plugin.Service
  const host = yield* PluginHost.make(plugin, "test")
  yield* make(file, undefined, platform).effect(host).pipe(Effect.provideService(App.Service, app))
})

const writeConfig = (dir: string, content: unknown) =>
  Effect.promise(async () => {
    const file = path.join(dir, "config.json")
    await Bun.write(file, typeof content === "string" ? content : JSON.stringify(content))
    return file
  })

const moeshiftConfig = {
  host: "127.0.0.1",
  port: 8123,
  timeout: 600,
  models: {
    "qwen-local": { args: { model: "/models/qwen.gguf", alias: "qwen-local", "ctx-size": 131_072 }, env: {} },
    "small-local": { args: { model: "/models/small.gguf", alias: "small-local" } },
  },
}

describe("MoEShiftPlugin", () => {
  it.effect("offers the models in MoEShift's config file in release builds", () =>
    Effect.gen(function* () {
      const providers = yield* Provider.Service
      const models = yield* Model.Service
      expect(ProviderPlugins.map((item) => item.id)).toContain("shiftcode.provider.moeshift")
      const dir = yield* tmpdirScoped()
      yield* addPlugin(yield* writeConfig(dir.path, moeshiftConfig))

      expect(yield* providers.get(providerID)).toEqual({
        id: providerID,
        name: "MoEShift (local)",
        package: "@opencode/ai/providers/openai-compatible",
        settings: { baseURL: "http://127.0.0.1:8123/v1", provider: "moeshift", apiKey: "" },
        activation: "enabled",
      })
      expect(yield* models.get(providerID, Model.ID.make("qwen-local"))).toMatchObject({
        modelID: "qwen-local",
        name: "qwen-local",
        capabilities: { tools: true, input: ["text"], output: ["text"] },
        limit: { context: 131_072, output: 32_768 },
        variants: [
          { id: "none", body: { chat_template_kwargs: { enable_thinking: false } } },
          { id: "low", body: { thinking_budget_tokens: 1_024 } },
          { id: "medium", body: { thinking_budget_tokens: 4_096 } },
        ],
      })
      // MoEShift's default context size when the model sets none.
      expect(yield* models.get(providerID, Model.ID.make("small-local"))).toMatchObject({
        limit: { context: 65_536, output: 16_384 },
      })
      // With no model configured, the first MoEShift model is the default rather than a cloud model.
      expect((yield* models.default())?.id).toBe(Model.ID.make("qwen-local"))
    }),
  )

  it.effect("applies MoEShift's defaults and leaves out budgets that don't fit the output limit", () =>
    Effect.gen(function* () {
      const providers = yield* Provider.Service
      const models = yield* Model.Service
      const dir = yield* tmpdirScoped()
      yield* addPlugin(
        yield* writeConfig(dir.path, { host: "0.0.0.0", models: { tiny: { args: { "ctx-size": 8_192 } } } }),
      )
      expect((yield* providers.get(providerID))?.settings?.baseURL).toBe("http://127.0.0.1:8080/v1")
      const model = yield* models.get(providerID, Model.ID.make("tiny"))
      expect(model?.limit).toEqual({ context: 8_192, output: 2_048 })
      expect(model?.variants.map((variant) => String(variant.id))).toEqual(["none", "low"])
    }),
  )

  it.effect("keeps opencode's providers outside release builds", () =>
    Effect.gen(function* () {
      const providers = yield* Provider.Service
      const dir = yield* tmpdirScoped()
      yield* addPlugin(yield* writeConfig(dir.path, moeshiftConfig), App.make({ channel: "local" }))
      expect(yield* providers.get(providerID)).toBeUndefined()
    }),
  )

  it.effect("offers no MoEShift provider on Windows", () =>
    Effect.gen(function* () {
      const providers = yield* Provider.Service
      const dir = yield* tmpdirScoped()
      yield* addPlugin(yield* writeConfig(dir.path, moeshiftConfig), release, "win32")
      expect(yield* providers.get(providerID)).toBeUndefined()
    }),
  )

  it.effect("adds no provider, quietly, for a missing or unusable file", () =>
    Effect.gen(function* () {
      const providers = yield* Provider.Service
      const dir = yield* tmpdirScoped()
      const logs: unknown[] = []
      const logger = Logger.layer([Logger.make((entry) => logs.push(entry.message))])
      const files = [
        path.join(dir.path, "missing.json"),
        yield* writeConfig(dir.path, "{ not json"),
        yield* writeConfig(dir.path, { models: { broken: { args: "ctx-size=4096" } } }),
        yield* writeConfig(dir.path, { models: {} }),
      ]
      yield* Effect.forEach(files, (file) => addPlugin(file).pipe(Effect.provide(logger)), { discard: true })
      expect(yield* providers.get(providerID)).toBeUndefined()
      expect(logs).toEqual([])
    }),
  )

  it.effect("picks up a model added to the file later", () =>
    Effect.gen(function* () {
      const models = yield* Model.Service
      const dir = yield* tmpdirScoped()
      const file = yield* writeConfig(dir.path, { models: { first: {} } })
      yield* addPlugin(file)
      expect(yield* models.get(providerID, Model.ID.make("first"))).toBeDefined()

      yield* writeConfig(dir.path, { models: { first: {}, second: { args: { "ctx-size": 32_768 } } } })
      yield* TestClock.adjust("30 seconds")
      expect(
        yield* eventually(models.get(providerID, Model.ID.make("second")), (model) => model !== undefined),
      ).toMatchObject({ limit: { context: 32_768 } })
    }),
  )

  it.effect("lets a configured moeshift provider and default model win", () =>
    Effect.gen(function* () {
      const providers = yield* Provider.Service
      const models = yield* Model.Service
      const plugin = yield* Plugin.Service
      const dir = yield* tmpdirScoped()
      yield* addPlugin(yield* writeConfig(dir.path, moeshiftConfig))
      yield* ConfigProviderPlugin.Plugin.effect(yield* PluginHost.make(plugin, "test")).pipe(
        Effect.provide(
          Config.testLayer([
            new Document({
              type: "document",
              info: Schema.decodeUnknownSync(Info)({
                model: "moeshift/small-local",
                providers: {
                  moeshift: {
                    name: "My MoEShift",
                    settings: { baseURL: "http://studio.local:8080/v1" },
                    models: {
                      "qwen-local": {
                        name: "Qwen",
                        limit: { context: 65_536 },
                        variants: [{ id: "none", body: { chat_template_kwargs: { enable_thinking: true } } }],
                      },
                    },
                  },
                },
              }),
            }),
          ]),
        ),
      )
      const provider = yield* providers.get(providerID)
      expect(provider?.name).toBe("My MoEShift")
      expect(provider?.settings?.baseURL).toBe("http://studio.local:8080/v1")
      const model = yield* models.get(providerID, Model.ID.make("qwen-local"))
      expect(model).toMatchObject({ name: "Qwen", limit: { context: 65_536, output: 32_768 } })
      expect(model?.variants.find((variant) => variant.id === "none")?.body).toEqual({
        chat_template_kwargs: { enable_thinking: true },
      })
      expect((yield* models.default())?.id).toBe(Model.ID.make("small-local"))
    }),
  )
})
