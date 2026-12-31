import { EOL } from "node:os"
import { OpenCode } from "@opencode/client"
import { Service } from "@opencode/client/effect/service"
import { Global } from "@opencode/util/global"
import { Product } from "@opencode/util/product"
import { Effect, Option } from "effect"
import { Commands, Server } from "../commands"
import { Runtime } from "../../framework/runtime"
import { waitForModel, waitForPlugins } from "../../services/plugin-startup"
import { ServerConnection } from "../../services/server-connection"
import { type Check, type Fix, Inspect } from "./doctor/inspect"

// shiftcode: explains whether a local model is set up right, and which setting to change when it isn't.
export default Runtime.handler(
  Commands.commands.doctor,
  Effect.fn("cli.doctor")(function* (input) {
    const remote = Option.getOrUndefined(Option.flatten(yield* Effect.serviceOption(Server)))
    if (remote !== undefined && !onThisMachine(remote)) {
      process.stderr.write(
        `${Product.name} doctor checks the model servers and config files of the machine it runs on, and --server is another one. Run it there.` +
          EOL,
      )
      process.exitCode = 1
      return
    }
    // Like `run`, uses the background server when it is up and never leaves a new one running.
    const { endpoint } = yield* ServerConnection.resolve({ autostart: false })
    const client = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) })
    const directory = process.cwd()
    const location = { directory }
    yield* waitForPlugins(client, directory).pipe(Effect.ignore)
    const entries = yield* Effect.tryPromise(() => client.config.get({ location }))
    // The default agent comes first.
    const agent = (yield* Effect.tryPromise(() => client.agent.list({ location }))).data.at(0)
    const models = yield* waitForModel(client, directory, agent?.model ?? Inspect.selection(entries), "2 seconds")
    const [automatic, integrations] = yield* Effect.all(
      [
        Effect.tryPromise(() => client.model.default({ location })),
        Effect.tryPromise(() => client.integration.list({ location })),
      ],
      { concurrency: "unbounded" },
    )
    const global = yield* Global.Service
    // A proxy is not a local host, and requests to the local network must not go through one.
    process.env.NO_PROXY = process.env.no_proxy = "*"
    if ((input.tools || input.speed) && !input.json)
      process.stderr.write("Asking the model; loading it first can take a while." + EOL)
    const checks = yield* Effect.promise(() =>
      Inspect.run({
        entries,
        models,
        automatic: automatic.data ?? undefined,
        agent: agent?.model && { id: agent.id, model: agent.model },
        connected: new Set(integrations.data.flatMap((item) => (item.connections.length ? [item.id] : []))),
        directory,
        home: global.home,
        config: global.config,
        tools: input.tools,
        speed: input.speed,
      }),
    )
    const ok = !checks.some((item) => item.status === "fail")
    process.stdout.write((input.json ? JSON.stringify({ ok, checks }, null, 2) : render(checks)) + EOL)
    if (!ok) process.exitCode = 1
  }),
)

export function render(checks: readonly Check[]) {
  const failed = checks.filter((item) => item.status === "fail").length
  const warned = checks.filter((item) => item.status === "warn").length
  return [
    ...checks.flatMap((item) => [
      `${item.status.padEnd(4)}  ${item.check.padEnd(7)}  ${item.message}`,
      ...(item.fixes ?? []).map(
        (fix, index) => `${" ".repeat(15)}${!index ? "" : fix.remove ? "and " : "or "}${instruction(fix)}`,
      ),
    ]),
    "",
    failed || warned
      ? [failed && `${failed} to fix`, warned && `${warned} to look at`].filter(Boolean).join(", ")
      : "Everything checked is fine.",
  ].join(EOL)
}

function instruction(fix: Fix) {
  if (!fix.key) return fix.hint ?? ""
  if (fix.remove) return `remove ${fix.key} from ${fix.file}`
  const value = fix.value === undefined ? "" : ` to ${JSON.stringify(fix.value)}`
  const hint = fix.hint ? (fix.value === undefined ? ` ${fix.hint}` : ` (${fix.hint})`) : ""
  return `set ${fix.key}${value}${value ? "" : hint} in ${fix.file}${value ? hint : ""}`
}

function onThisMachine(url: string) {
  const host = new URL(url).hostname
  return host === "localhost" || host === "[::1]" || host.startsWith("127.")
}
