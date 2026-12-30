import type { ConfigGetOutput, ModelInfo, ModelRef, OpenCodeClient } from "@opencode/client"
import { Model } from "@opencode/schema/model"
import { LocalServer } from "@opencode/util/local-server"
import { EOL } from "node:os"
import { Duration, Effect, Schedule, Schema } from "effect"

export class PluginsNotLoadedError extends Schema.TaggedError<PluginsNotLoadedError>()("PluginsNotLoadedError", {
  directory: Schema.String,
  timeout: Schema.String,
}) {
  override get message() {
    return `No plugins were active in ${this.directory} after ${this.timeout}, so the result would be incomplete`
  }
}

// Catalog reads return whatever is loaded, and a cold Location lists no plugins until its first activation.
// One-shot commands read once and exit, so they give that first activation a moment before reading, and fail rather
// than print a result from a Location with nothing active yet. This only detects the cold case: once anything is
// active (local plugins apply before package installs finish), the list is non-empty and the wait ends.
export const waitForPlugins = (client: OpenCodeClient, directory: string, timeout: Duration.Input = "5 seconds") =>
  Effect.tryPromise((signal) => client.plugin.list({ location: { directory } }, { signal })).pipe(
    Effect.repeat({
      until: (plugins) => plugins.data.length > 0,
      schedule: Schedule.spaced("25 millis").pipe(Schedule.upTo({ duration: timeout })),
    }),
    // A failed request is left to the read that follows, which reports it.
    Effect.orElseSucceed(() => undefined),
    Effect.flatMap((plugins) =>
      plugins && plugins.data.length === 0
        ? Effect.fail(
            new PluginsNotLoadedError({ directory, timeout: Duration.format(Duration.fromInputUnsafe(timeout)) }),
          )
        : Effect.void,
    ),
  )

/**
 * shiftcode: a local server's models appear only after its plugin has loaded and asked the server, so a one-shot
 * command polls for the model it needs, or for any. The first read answers when the server is warm. Returns what is
 * listed in the end; a failed request is left to the command's next call, which reports it. With `replaceable`,
 * another local model will do instead of the wanted one, so once there is one the wait is short.
 */
export const waitForModel = (
  client: OpenCodeClient,
  directory: string,
  wanted?: Pick<ModelRef, "providerID" | "id">,
  timeout: Duration.Input = "5 seconds",
  replaceable = false,
) =>
  Effect.suspend(() => {
    let listed: number | undefined
    const settled = (models: readonly ModelInfo[]) => {
      if (!wanted) return models.length > 0
      if (findModel(models, wanted)) return true
      // A provider that already lists other models has answered, so a mistyped name doesn't take the whole wait.
      const answered = models.some((model) => model.providerID === wanted.providerID)
      if (!answered && !(replaceable && LocalServer.pick(models, true))) return false
      listed ??= Date.now()
      return Date.now() - listed >= 1_000
    }
    return Effect.tryPromise((signal) => client.model.list({ location: { directory } }, { signal })).pipe(
      Effect.map((response) => response.data),
      Effect.repeat({
        until: settled,
        schedule: Schedule.spaced("50 millis").pipe(Schedule.upTo({ duration: timeout })),
      }),
      Effect.orElseSucceed(() => []),
    )
  })

/**
 * shiftcode: gives the model a run needs time to appear. `selected` is one the server will insist on. Without it, the
 * agent's or the configured model is used only if it exists, so this returns what to tell the user when it doesn't.
 */
export const settleModel = Effect.fnUntraced(function* (
  client: OpenCodeClient,
  input: {
    readonly directory: string
    readonly selected?: Pick<ModelRef, "providerID" | "id">
    readonly agent?: string
    /** An existing Session may stay on the model it ran on last, so nothing is said about which one replaces it. */
    readonly resumed?: boolean
    readonly timeout?: Duration.Input
  },
) {
  const location = { directory: input.directory }
  if (input.selected) {
    yield* waitForModel(client, input.directory, input.selected, input.timeout)
    return undefined
  }
  yield* waitForPlugins(client, input.directory, input.timeout).pipe(Effect.ignore)
  const [entries, agents] = yield* Effect.all(
    [
      Effect.tryPromise(() => client.config.get({ location })).pipe(Effect.orElseSucceed(() => [])),
      Effect.tryPromise(() => client.agent.list({ location })).pipe(
        Effect.map((response) => response.data),
        Effect.orElseSucceed(() => []),
      ),
    ],
    { concurrency: "unbounded" },
  )
  const agent = input.agent ? agents.find((agent) => agent.id === input.agent) : agents[0]
  const wanted = agent?.model ?? configuredModel(entries)
  const fallback = Effect.tryPromise((signal) => client.model.default({ location }, { signal })).pipe(
    Effect.map((response) => response.data),
  )
  if (!wanted) {
    // The server names a model here only if it may use it without being asked, so a cloud provider that is listed at
    // once doesn't end the wait for a local one.
    yield* fallback.pipe(
      Effect.repeat({
        until: (model) => Boolean(model),
        schedule: Schedule.spaced("50 millis").pipe(Schedule.upTo({ duration: input.timeout ?? "5 seconds" })),
      }),
      Effect.ignore,
    )
    return undefined
  }
  const models = yield* waitForModel(client, input.directory, wanted, input.timeout, true)
  if (findModel(models, wanted)) return undefined
  const name = `${wanted.providerID}/${wanted.id}`
  const used = input.resumed ? undefined : yield* fallback.pipe(Effect.orElseSucceed(() => undefined))
  const source = agent?.model ? `the ${agent.id} agent's model` : "the configured model"
  return `${name}, ${source}, is not available.${used ? ` Using ${used.providerID}/${used.id} instead.` : ""}`
})

const findModel = (models: readonly ModelInfo[], ref: Pick<ModelRef, "providerID" | "id">) =>
  models.find((model) => model.providerID === ref.providerID && model.id === ref.id)

function configuredModel(entries: ConfigGetOutput) {
  const model = entries.flatMap((entry) => (entry.type === "document" ? (entry.info.model ?? []) : [])).at(-1)
  if (!model) return undefined
  if (typeof model !== "string") return { providerID: model.providerID, id: model.model }
  const parsed = Model.Ref.parse(model)
  return { providerID: parsed.providerID, id: parsed.id }
}

// For commands that print a catalog for scripts: report the timeout on stderr and exit non-zero instead of printing.
export const reportPluginsNotLoaded = (error: PluginsNotLoadedError) =>
  Effect.sync(() => {
    process.stderr.write(error.message + EOL)
    process.exitCode = 1
  })
