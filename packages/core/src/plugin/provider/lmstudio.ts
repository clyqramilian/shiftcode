import { Effect, Schema } from "effect"
import { createLocalProviderPlugin } from "./local.js"

const RemoteModel = Schema.Struct({
  type: Schema.String,
  key: Schema.String,
  display_name: Schema.String,
  architecture: Schema.NullOr(Schema.String).pipe(Schema.optional),
  loaded_instances: Schema.Array(
    Schema.Struct({
      config: Schema.Struct({ context_length: Schema.Int }),
    }),
  ),
  // Null for decision models whose context is unknown.
  max_context_length: Schema.NullOr(Schema.Int),
  capabilities: Schema.Struct({
    vision: Schema.Boolean,
    trained_for_tool_use: Schema.Boolean,
    // "off", "on", "low", "medium" and "high".
    reasoning: Schema.NullOr(Schema.Struct({ allowed_options: Schema.Array(Schema.String) })).pipe(Schema.optional),
  }).pipe(Schema.optional),
  has_vision_adapter: Schema.Boolean.pipe(Schema.optional),
})

const Response = Schema.Struct({ models: Schema.Array(RemoteModel) })

// What LM Studio loads a model with on demand unless its own default was changed (DEFAULT_CONTEXT_LENGTH in 0.4.32).
const DEFAULT_CONTEXT = 8192

/** The context each model was last seen loaded with, by server. */
const loads = new Map<string, Map<string, number>>()

export const make = createLocalProviderPlugin({
  id: "opencode.provider.lmstudio",
  providerID: "lmstudio",
  name: "LM Studio",
  origin: "http://127.0.0.1:1234",
  stripPathSuffix: /\/(?:api\/)?v1$/,
  discover: (client) =>
    Effect.gen(function* () {
      const response = yield* client.getJson("/api/v1/models", Response)
      const last = loads.get(client.root) ?? new Map<string, number>()
      loads.set(client.root, last)
      return response.models
        .filter((model) => (model.type === "llm" || model.type === "decision") && model.key.length > 0)
        .toSorted((a, b) => a.key.localeCompare(b.key))
        .map((model) => {
          if (model.loaded_instances.length > 0)
            last.set(model.key, Math.min(...model.loaded_instances.map((instance) => instance.config.context_length)))
          const maximum = model.max_context_length || undefined
          if (!client.shiftcode && model.loaded_instances.length === 0) return { ...model, context: maximum }
          return {
            ...model,
            // shiftcode: the maximum is what the model could do. Loading it on demand gives it far less.
            context:
              last.get(model.key) ??
              (model.type === "decision" ? maximum : Math.min(maximum ?? DEFAULT_CONTEXT, DEFAULT_CONTEXT)),
          }
        })
    }),
  model: (item) => ({
    id: item.key,
    name: item.display_name || item.key,
    family: item.architecture,
    type: item.type === "decision" ? "decision" : "chat",
    tools: item.capabilities?.trained_for_tool_use,
    vision: item.capabilities?.vision ?? item.has_vision_adapter,
    context: item.context,
    // `reasoning_effort` takes the same names, and "none" for "off". "on" is what a request without one gets.
    efforts: item.capabilities?.reasoning?.allowed_options
      .filter((option) => option !== "on")
      .map((option) => (option === "off" ? "none" : option)),
  }),
})

export const LMStudioPlugin = make()
