import { Effect, Schema } from "effect"
import { createLocalProviderPlugin } from "./local.js"

const Details = Schema.Struct({
  parent_model: Schema.String.pipe(Schema.optional),
  format: Schema.String,
  family: Schema.String,
  families: Schema.Array(Schema.String).pipe(Schema.optional),
  parameter_size: Schema.String,
  quantization_level: Schema.String,
})

const RemoteModel = Schema.Struct({
  name: Schema.String,
  model: Schema.String,
  remote_model: Schema.String.pipe(Schema.optional),
  remote_host: Schema.String.pipe(Schema.optional),
  modified_at: Schema.String,
  size: Schema.Int,
  digest: Schema.String,
  details: Details,
})

const TagsResponse = Schema.Struct({ models: Schema.Array(RemoteModel) })
const ShowRequest = Schema.Struct({ model: Schema.String })
const ShowResponse = Schema.Struct({
  parameters: Schema.String.pipe(Schema.optional),
  license: Schema.String.pipe(Schema.optional),
  modified_at: Schema.String.pipe(Schema.optional),
  details: Details.pipe(Schema.optional),
  template: Schema.String.pipe(Schema.optional),
  capabilities: Schema.Array(Schema.String).pipe(Schema.optional),
  model_info: Schema.Record(Schema.String, Schema.Unknown).pipe(Schema.optional),
  // Resolves the model's `num_ctx` and OLLAMA_CONTEXT_LENGTH. Newer servers only, and absent while the size is automatic.
  serving_context_length: Schema.Finite.pipe(Schema.optional),
  // The `think` values the model takes: booleans, named levels, or both.
  thinking: Schema.NullOr(Schema.Struct({ values: Schema.NullOr(Schema.Array(Schema.Unknown)) })).pipe(Schema.optional),
})
const RunningResponse = Schema.Struct({
  models: Schema.Array(Schema.Struct({ digest: Schema.String, context_length: Schema.Finite.pipe(Schema.optional) })),
})

type Shown = {
  readonly digest: string
  readonly info: typeof ShowResponse.Type
  /** The context it was last seen loaded with, whoever loaded it. */
  readonly seen?: number
  /** The context the server picks for a request that names none, as far as it has shown. */
  readonly automatic?: number
  /** The server may have restarted with other settings since. */
  readonly stale?: boolean
}
type DiscoveredModel = typeof RemoteModel.Type & { show: typeof ShowResponse.Type; context: number | undefined }
type ShowCache = {
  apiKey?: string
  entries: Map<string, Shown>
}

// Ollama sizes an automatic context to the machine when it loads the model, one of these by memory (`defaultNumCtx`
// and `nextLowerAutoNumCtx` in 0.40.26), or the trained maximum when that is less.
const AUTOMATIC_CONTEXTS = [4096, 32_768, 262_144]
// shiftcode: the middle one stands in until `/api/ps` reports the real size.
const ESTIMATED_CONTEXT = 32_768

const shows = new Map<string, ShowCache>()

export const make = createLocalProviderPlugin({
  id: "opencode.provider.ollama",
  providerID: "ollama",
  name: "Ollama",
  origin: "http://127.0.0.1:11434",
  stripPathSuffix: /\/(?:v1|api)$/,
  discover: (client) =>
    Effect.gen(function* () {
      const cached = shows.get(client.root)
      const previous = cached && cached.apiKey === client.apiKey ? cached.entries : new Map<string, Shown>()
      shows.set(client.root, { apiKey: client.apiKey, entries: previous })
      const response = yield* client
        .getJson("/api/tags", TagsResponse)
        .pipe(
          Effect.tapError(() =>
            Effect.sync(() => previous.forEach((shown, model) => previous.set(model, { ...shown, stale: true }))),
          ),
        )
      const summaries = response.models
        .filter((model) => model.model.length > 0)
        .toSorted((a, b) => a.model.localeCompare(b.model))
      const running = new Map(
        (yield* client
          .getJson("/api/ps", RunningResponse)
          .pipe(Effect.orElseSucceed(() => ({ models: [] })))).models.flatMap((model) =>
          model.context_length ? [[model.digest, model.context_length] as const] : [],
        ),
      )
      const entries = new Map<string, Shown>()
      const models = yield* Effect.forEach(
        summaries,
        (model) =>
          Effect.gen(function* () {
            const named = previous.get(model.model)
            const saved = named?.digest === model.digest ? named : undefined
            const loaded = running.get(model.digest)
            // A size nothing explains means the server's settings changed. `seen` remembers it, so this asks once.
            const current =
              loaded === undefined || loaded === saved?.seen || (saved && loaded === configuredContext(saved.info))
            const shown =
              saved && !saved.stale && current
                ? saved
                : yield* client.postJson("/api/show", ShowRequest, { model: model.model }, ShowResponse).pipe(
                    Effect.map((info): Shown => ({ digest: model.digest, info })),
                    Effect.catch((error) =>
                      saved ? Effect.succeed<Shown>({ ...saved, stale: true }) : Effect.fail(error),
                    ),
                  )
            const configured = configuredContext(shown.info)
            const trained = trainedContext(shown.info)
            // A size that came from a setting says nothing about the automatic one.
            const automatic = configured === undefined ? automaticContext(loaded, saved?.automatic, trained) : undefined
            entries.set(model.model, { ...shown, seen: loaded ?? saved?.seen, automatic })
            return {
              ...model,
              show: shown.info,
              // Ollama's cloud always serves the whole context.
              context: model.remote_host
                ? trained
                : (configured ??
                  automatic ??
                  (client.shiftcode ? Math.min(trained ?? ESTIMATED_CONTEXT, ESTIMATED_CONTEXT) : trained)),
            }
          }).pipe(Effect.orElseSucceed(() => undefined)),
        { concurrency: 4 },
      )
      shows.set(client.root, { apiKey: client.apiKey, entries })
      return models.filter(
        (model): model is DiscoveredModel =>
          model !== undefined && (model.show.capabilities?.includes("completion") ?? false),
      )
    }),
  model: (item) => ({
    id: item.model,
    name: item.name || item.model,
    family: item.show.details?.family || item.details.family,
    tools: item.show.capabilities?.includes("tools"),
    vision: item.show.capabilities?.includes("vision"),
    context: item.context,
    cloud: item.remote_host !== undefined && item.remote_host !== "",
    // `reasoning_effort` takes the model's own level names, and "none" for `think: false`.
    efforts: item.show.thinking?.values?.flatMap((value) =>
      value === false ? ["none"] : typeof value === "string" ? [value] : [],
    ),
  }),
})

function trainedContext(show: typeof ShowResponse.Type) {
  return Object.entries(show.model_info ?? {})
    .flatMap(([key, value]) =>
      key.endsWith(".context_length") && typeof value === "number" && value > 0 ? [value] : [],
    )
    .at(0)
}

/** The context a setting fixes, or undefined while Ollama picks it at load. A prompt over it silently loses its start. */
function configuredContext(show: typeof ShowResponse.Type) {
  if (show.serving_context_length) return show.serving_context_length
  const size = Number(/^num_ctx\s+(\d+)\s*$/m.exec(show.parameters ?? "")?.[1])
  return size > 0 ? Math.min(size, trainedContext(show) ?? size) : undefined
}

/**
 * What a request without a size gets, given the size the model is loaded with now. Another client's `num_ctx` is not it:
 * Ollama loads the model again for such a request. An older server doesn't report OLLAMA_CONTEXT_LENGTH, which looks the
 * same, so another size counts when it is larger than what is known.
 */
function automaticContext(loaded: number | undefined, known: number | undefined, trained = Number.POSITIVE_INFINITY) {
  if (loaded === undefined) return known
  if (AUTOMATIC_CONTEXTS.some((size) => Math.min(size, trained) === loaded)) return loaded
  return loaded > (known ?? AUTOMATIC_CONTEXTS[0]) ? loaded : known
}

export const OllamaPlugin = make()
