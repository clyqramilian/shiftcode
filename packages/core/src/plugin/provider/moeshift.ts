import path from "node:path"
import { define } from "@opencode/plugin/effect/plugin"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { Duration, Effect, Option, Schema } from "effect"
import { App } from "../../app.js"
import { Environment } from "../../environment/index.js"
import { Model } from "../../model.js"
import type { PluginInternal } from "../internal.js"

// shiftcode: MoEShift is the server shiftcode is built for, so release builds offer it without configuration. Its
// `/v1/models` reports no context size, and compaction must start before the server's `ctx-size` is reached, so
// the models and their windows come from MoEShift's own config file rather than from the server. Reading the file
// also lists the models while the server is stopped (shiftcode can start it), so the default model doesn't depend
// on whether the server answered in time.

const providerID = "moeshift"

// MoEShift's own defaults when a key is absent.
const HOST = "127.0.0.1"
const PORT = 8080
const CONTEXT = 65_536

const Arg = Schema.Union([Schema.String, Schema.Finite, Schema.Boolean, Schema.Null])
const File = Schema.Struct({
  host: Schema.String.pipe(Schema.optional),
  port: Schema.Int.pipe(Schema.optional),
  models: Schema.Record(
    Schema.String,
    Schema.Struct({ args: Schema.Record(Schema.String, Arg).pipe(Schema.optional) }),
  ),
})
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(File))

/** `$XDG_CONFIG_HOME/moeshift/config.json`, else `~/.config/moeshift/config.json`, as MoEShift reads it. */
export const configPath = () => path.join(path.dirname(Global.Path.config), "moeshift", "config.json")

export function make(
  file = configPath(),
  interval: Duration.Input = "30 seconds",
  platform: NodeJS.Platform = process.platform,
) {
  return define({
    id: "shiftcode.provider.moeshift",
    effect: Effect.fn(function* (ctx) {
      const app = yield* App.Service
      // Tests and dev runs keep opencode's providers.
      if (!App.shiftcodeDefaults(app)) return
      // MoEShift doesn't run on Windows: shiftcode there uses the providers in its config, such as LM Studio.
      if (platform === "win32") return
      // The file and the server live on this machine, not on a remote environment's.
      const environment = yield* Effect.serviceOption(Environment.Service)
      if (Option.isSome(environment) && !environment.value.local) return
      const fs = yield* FSUtil.Service
      const loaded = { text: undefined as string | undefined, server: undefined as ReturnType<typeof server> }

      // Registered before the config provider plugin, so a `moeshift` provider in the user's config overlays this
      // one: its baseURL, package, model names, limits and variants win wherever it sets them.
      yield* ctx.provider.transform((providers) => {
        const current = loaded.server
        if (!current) return
        providers.update(providerID, (provider) => {
          provider.name = "MoEShift (local)"
          provider.activation = "enabled"
          provider.package = "@opencode/ai/providers/openai-compatible"
          provider.settings = { baseURL: current.baseURL, provider: providerID, apiKey: "" }
        })
        for (const spec of current.models)
          providers.models.update(providerID, spec.id, (model) => {
            model.modelID = Model.ID.make(spec.id)
            model.name = spec.id
            model.capabilities = { tools: true, input: ["text"], output: ["text"] }
            model.limit = { context: spec.context, output: spec.output }
            model.variants = variants(spec.output)
          })
      })

      // Without a configured default the first available model would be a cloud one, and the first prompt would
      // send the project there. shiftcode is for MoEShift, so its first configured model is the default instead.
      // The config provider plugin runs later and sets a configured `model` over this.
      yield* ctx.model.transform((models) => {
        const first = loaded.server?.models[0]
        if (first && models.default.get() === undefined) models.default.set(providerID, first.id)
      })

      // Rereading picks up a model added with `moeshift` setup without restarting shiftcode.
      const refresh = Effect.gen(function* () {
        const text = yield* fs.readFileStringSafe(file).pipe(Effect.orElseSucceed(() => undefined))
        if (text === loaded.text) return
        loaded.text = text
        loaded.server = text === undefined ? undefined : server(text)
        yield* ctx.provider.reload()
      })
      yield* refresh
      yield* Effect.sleep(interval).pipe(Effect.andThen(refresh), Effect.forever, Effect.forkScoped)
    }),
  } satisfies PluginInternal.InternalPlugin)
}

export const MoEShiftPlugin = make()

/** The server and its models, or undefined for a file MoEShift couldn't use either. */
function server(text: string) {
  const file = Option.getOrUndefined(decode(text))
  if (!file) return undefined
  const models = Object.entries(file.models).map(([id, entry]) => {
    const size = Number(entry.args?.["ctx-size"] ?? CONTEXT)
    const context = Number.isInteger(size) && size > 0 ? size : CONTEXT
    // A quarter of the window, at most 32k: at ~14 tokens/s that bounds a runaway step to about 20 minutes on the
    // default 64k window, and the request asks for less when the prompt leaves less room.
    return { id, context, output: Math.min(32_768, Math.floor(context / 4)) }
  })
  if (models.length === 0) return undefined
  // A server bound to every interface is reached on loopback.
  const host = file.host === undefined || file.host === "0.0.0.0" ? HOST : file.host
  return { baseURL: `http://${host}:${file.port ?? PORT}/v1`, models }
}

/**
 * Generation runs at about 14 tokens/s, so thinking is most of a step's wall time. These variants only change the
 * request body, never the prompt the server caches: `none` turns thinking off, `low` and `medium` cap it.
 */
function variants(output: number) {
  return [
    { id: Model.VariantID.make("none"), body: { chat_template_kwargs: { enable_thinking: false } } },
    ...(
      [
        ["low", 1_024],
        ["medium", 4_096],
      ] as const
    )
      .filter(([, budget]) => budget < output)
      .map(([id, budget]) => ({ id: Model.VariantID.make(id), body: { thinking_budget_tokens: budget } })),
  ]
}
