export * as Inspect from "./inspect"

import { existsSync } from "node:fs"
import { stat } from "node:fs/promises"
import path from "node:path"
import type { ConfigEntry, ModelInfo, ModelRef } from "@opencode/client"
import { LocalServer } from "@opencode/util/local-server"
import { Product } from "@opencode/util/product"
import type { ServedModel } from "@opencode/util/served-model"
import { ConfigFiles } from "./config-files"
import { Generate } from "./generate"
import { Probe } from "./probe"

// shiftcode: the checks behind `shiftcode doctor`. The model servers are asked directly, so what is reported is what
// they serve and not what the config says about them.

export type Fix = {
  readonly file?: string
  readonly key?: string
  /** Missing when only the user can know it. */
  readonly value?: unknown
  readonly remove?: boolean
  /** What to do outside the config. */
  readonly hint?: string
}

export type Check = {
  readonly check: "config" | "model" | "server" | "context" | "tools" | "speed"
  readonly status: "ok" | "warn" | "fail"
  readonly message: string
  readonly fixes?: readonly Fix[]
  readonly measured?: Generate.Speed
}

export type Known = {
  readonly name: string
  readonly providerID?: string
  readonly origin: string
  readonly start: string
}

/** Where servers listen by default, and how to start one. */
export const KNOWN: readonly Known[] = [
  { name: "Ollama", providerID: "ollama", origin: "http://127.0.0.1:11434", start: "ollama serve" },
  { name: "LM Studio", providerID: "lmstudio", origin: "http://127.0.0.1:1234", start: "lms server start" },
  {
    name: "llama.cpp",
    providerID: "local-8080",
    origin: "http://127.0.0.1:8080",
    start: "llama-server -m <model.gguf> --jinja --ctx-size 32768",
  },
  { name: "vLLM", providerID: "vllm", origin: "http://127.0.0.1:8000", start: "vllm serve <model>" },
]

export type Input = {
  readonly entries: readonly ConfigEntry[]
  readonly models: readonly ModelInfo[]
  /** The model a new session gets when the config names none. */
  readonly automatic?: ModelInfo
  /** The agent of a new session when it has a model of its own, which comes before the configured one. */
  readonly agent?: { readonly id: string; readonly model: Pick<ModelRef, "providerID" | "id"> }
  /** Providers with a key saved by `/connect`, which only the ShiftCode server can read. */
  readonly connected: ReadonlySet<string>
  readonly directory: string
  readonly home: string
  /** The global config directory. */
  readonly config: string
  readonly known?: readonly Known[]
  readonly timeout?: number
  readonly tools: boolean
  readonly speed: boolean
}

type Provider = { readonly id: string; readonly baseURL: string; readonly models: readonly Model[] } & Pick<
  Generate.Target,
  "headers" | "secrets"
>
type Model = {
  readonly id: string
  readonly modelID: string
  readonly info?: ModelInfo
  /** Whether the config has an entry for it, rather than a server listing it. */
  readonly configured: boolean
  /** Whether the config sets its context, so it isn't a default. */
  readonly limited: boolean
}

/**
 * Core's first request with a short task: the median `first_prompt_tokens` of 12 benchmark tasks on a 30B model, which
 * took 2,073 to 2,324 (docs/shiftcode/benchmark.md, 2026-12-30).
 */
const CORE_TOKENS = 2_200
const SMALL_CONTEXT = 16_384
const GOOD_CONTEXT = 32_768

export async function run(input: Input): Promise<readonly Check[]> {
  const timeout = input.timeout ?? 3_000
  const known = input.known ?? KNOWN
  const files = await ConfigFiles.read(input.entries, input.directory)
  const global = ConfigFiles.globalFile(input.config)
  const selected = input.agent?.model ?? selection(input.entries)
  const providers = localProviders(input)
  const unclaimed = known.filter(
    (item) => !providers.some((provider) => address(provider.baseURL) === address(item.origin)),
  )
  const [listings, found, instructions] = await Promise.all([
    Promise.all(providers.map((item) => Probe.listing(item.baseURL, { headers: item.headers, timeout }))),
    Promise.all(
      unclaimed.map(async (item) => ({ ...item, listing: await Probe.listing(`${item.origin}/v1`, { timeout }) })),
    ),
    instructionTokens(input),
  ])
  const running = found.flatMap((item) => (item.listing.type === "ok" ? [{ ...item, listing: item.listing }] : []))

  const servers = await Promise.all(
    providers.map(async (provider, index) => {
      const listing = listings[index]!
      const checks = [serverCheck(provider, listing)]
      if (listing.type !== "ok") return { provider, checks }
      const models = provider.models.filter(
        (item) => item.configured || (selected?.providerID === provider.id && selected.id === item.id),
      )
      const unknown = models.filter((item) => served(listing.models, item.modelID)?.context === undefined)
      const native = unknown.length
        ? await Probe.native(
            listing.baseURL,
            unknown.map((item) => item.modelID),
            { headers: provider.headers, timeout },
          )
        : new Map<string, Probe.Native>()
      return {
        provider,
        listing,
        checks: [
          ...checks,
          ...models.flatMap((item) => modelChecks(provider, item, listing.models, native.get(item.modelID))),
        ],
      }
    }),
  )

  return [
    ...configChecks(),
    selectedCheck(),
    ...invalidAddresses(),
    ...servers.flatMap((item) => item.checks),
    ...running.map(unlistedCheck),
    ...nothingRunning(),
    ...(await generated()),
  ]

  function configChecks(): Check[] {
    if (files.length === 0)
      return [{ check: "config", status: "ok", message: `no config file; ${global} would be the global one` }]
    return files.map((file): Check => {
      if (file.error)
        return {
          check: "config",
          status: "fail",
          message: `${file.path} is ignored: ${file.error}`,
          fixes: [{ hint: `correct the file; until then ${Product.title} runs without it` }],
        }
      if (!file.loaded)
        return {
          check: "config",
          status: "warn",
          message: `${file.path} is valid, but ${Product.title} doesn't use it`,
        }
      return { check: "config", status: "ok", message: file.path }
    })
  }

  function selectedCheck(): Check {
    const setting = input.agent
      ? ConfigFiles.agent(files, global, input.agent.id, "model")
      : ConfigFiles.top(files, global, "model")
    const own = input.agent ? `, the ${input.agent.id} agent's model,` : ""
    if (!selected) {
      const first = input.automatic
      if (first)
        return { check: "model", status: "ok", message: `not set; new sessions use ${first.providerID}/${first.id}` }
      return { check: "model", status: "fail", message: "not set, and no local model was found" }
    }
    const name = `${selected.providerID}/${selected.id}`
    const model = input.models.find((item) => item.providerID === selected.providerID && item.id === selected.id)
    if (model && model.settings?.baseURL === undefined && model.package?.includes("openai-compatible"))
      return {
        check: "model",
        status: "fail",
        message: `${name} has no server address`,
        fixes: [
          {
            ...ConfigFiles.provider(files, global, selected.providerID, {
              provider: ["options", "baseURL"],
              providers: ["settings", "baseURL"],
            }),
            hint: "to the server's address, such as http://127.0.0.1:8080/v1",
          },
        ],
      }
    if (model)
      return {
        check: "model",
        status: "ok",
        message: remote(model)
          ? `${name}${own} is not on a local server, so it isn't checked`
          : name + own.replace(/,$/, ""),
      }
    const siblings = input.models.filter((item) => item.providerID === selected.providerID)
    const close =
      closest(
        selected.id,
        siblings.map((item) => item.id),
      ) ?? (siblings.length === 1 ? siblings[0]!.id : undefined)
    const other = close === undefined ? input.models.find((item) => item.id === selected.id) : undefined
    const value = close !== undefined ? `${selected.providerID}/${close}` : other && `${other.providerID}/${other.id}`
    const server = known.find((item) => item.providerID === selected.providerID)
    return {
      check: "model",
      status: "fail",
      message: `${name}${own} doesn't exist${siblings.length ? `; ${selected.providerID} has ${some(siblings.map((item) => item.id))}` : `; there is no provider ${selected.providerID} with models`}`,
      fixes: [
        ...(value ? [{ ...setting, value }] : []),
        ...(!siblings.length && server ? [{ hint: `start ${server.name}: ${server.start}` }] : []),
        ...(!value &&
        !siblings.length &&
        !server &&
        !LocalServer.isLocal(settings(input.entries, selected.providerID).baseURL)
          ? [{ hint: `a cloud model needs "plugins": ["opencode.models.dev"]; a local one an entry under provider` }]
          : []),
      ],
    }
  }

  /** Addresses nothing can be sent to. The value isn't repeated where it could hold a password or key. */
  function invalidAddresses(): Check[] {
    return configured(input.entries).flatMap((id): Check[] => {
      const value = settings(input.entries, id).baseURL
      if (typeof value !== "string" || usable(value)) return []
      const local = `http://${value}`
      const complete = LocalServer.isLocal(local) ? local : `https://${value}`
      const plain = !/:\/\/|[@?#\s]/.test(value) && usable(complete)
      return [
        {
          check: "server",
          status: "fail",
          message: `${id}  its address must start with http:// or https:// and have a valid host and port`,
          fixes: [
            {
              ...ConfigFiles.provider(files, global, id, {
                provider: ["options", "baseURL"],
                providers: ["settings", "baseURL"],
              }),
              ...(plain ? { value: complete } : { hint: "to an address such as http://127.0.0.1:8080/v1" }),
            },
          ],
        },
      ]
    })
  }

  /** Whether a listed model runs elsewhere, so that no server on this machine matters to it. */
  function remote(model: ModelInfo) {
    const baseURL = model.settings?.baseURL
    return !LocalServer.isLocal(baseURL) && (typeof baseURL !== "string" || usable(baseURL))
  }

  function serverCheck(provider: Provider, listing: Probe.Listing): Check {
    const shown = `${provider.id}  ${Probe.trim(provider.baseURL)}`
    const where = ConfigFiles.provider(files, global, provider.id, {
      provider: ["options", "baseURL"],
      providers: ["settings", "baseURL"],
    })
    const fail = (message: string, ...fixes: Fix[]): Check => ({
      check: "server",
      status: "fail",
      message: `${shown}  ${message}`,
      fixes,
    })
    if (listing.type === "ok" && !listing.moved)
      return { check: "server", status: "ok", message: `${shown}  ${plural(listing.models.length, "model")}` }
    if (listing.type === "ok")
      return fail("has no model list; the address is incomplete", { ...where, value: listing.baseURL })
    if (listing.type === "loading")
      return {
        check: "server",
        status: "warn",
        message: `${shown}  still loading its model; run this again in a moment`,
      }
    const elsewhere = { ...where, hint: "to the server's address" }
    if (listing.type === "no-list")
      return fail(
        `answers with HTTP ${listing.status}, but has no model list there or at /v1; it may be another program`,
        elsewhere,
      )
    if (listing.type === "status") {
      if (listing.status !== 401 && listing.status !== 403) return fail(`answered HTTP ${listing.status}`)
      if (input.connected.has(provider.id))
        return {
          check: "server",
          status: "warn",
          message: `${shown}  needs a key; the one saved with /connect can't be read here, so nothing more is checked`,
        }
      const key = ConfigFiles.provider(files, global, provider.id, {
        provider: ["options", "apiKey"],
        providers: ["settings", "apiKey"],
      })
      return fail(
        provider.secrets.length
          ? `rejected the configured key (HTTP ${listing.status})`
          : `needs an API key (HTTP ${listing.status})`,
        { ...key, value: "{env:YOUR_KEY_VARIABLE}" },
      )
    }
    const host = new URL(provider.baseURL)
    const start = known.find((item) => address(item.origin) === address(provider.baseURL))
    const restart = { hint: start ? `start ${start.name}: ${start.start}` : "start the server" }
    if (listing.reason === "refused")
      return fail(
        `refused the connection: nothing listens on port ${host.port || (host.protocol === "https:" ? 443 : 80)}`,
        restart,
        elsewhere,
      )
    if (listing.reason === "unresolved") return fail(`the host name ${host.hostname} can't be found`, elsewhere)
    if (listing.reason === "timeout") return fail(`didn't answer in ${timeout / 1000} seconds`, restart, elsewhere)
    return fail(`can't be reached (${listing.code})`, elsewhere)
  }

  function modelChecks(
    provider: Provider,
    model: Model,
    list: readonly ServedModel.Info[],
    native: Probe.Native | undefined,
  ): Check[] {
    const name = `${provider.id}/${model.id}`
    const info = served(list, model.modelID)
    const ids = list.map((item) => item.id)
    // llama.cpp with one model answers with it whatever name a request has.
    const only = !info && list.length === 1 && list[0]!.ownedBy === "llamacpp" ? list[0] : undefined
    const missing: Check[] = info
      ? []
      : [
          {
            check: "model",
            status: only ? "warn" : "fail",
            message: only
              ? `${name} is called ${only.id} by the server, which answers to any name`
              : `${name} is not on the server${ids.length ? `, which has ${some(ids)}` : ", which has no models"}`,
            fixes: rename(
              provider,
              model,
              only?.id ?? closest(model.modelID, ids) ?? (ids.length === 1 ? ids[0] : undefined),
            ),
          },
        ]
    if (!info && !only) return missing
    const tools = info?.tools ?? native?.tools
    return [
      ...missing,
      ...contextChecks(provider, model, name, info ?? only!, native),
      ...(tools === false
        ? [
            {
              check: "tools",
              status: "warn",
              message: `${name} has no tool calling according to the server; an agent needs it`,
            } satisfies Check,
          ]
        : []),
    ]
  }

  function rename(provider: Provider, model: Model, id: string | undefined): Fix[] {
    if (id === undefined) return []
    if (!model.configured)
      return [
        {
          ...(input.agent
            ? ConfigFiles.agent(files, global, input.agent.id, "model")
            : ConfigFiles.top(files, global, "model")),
          value: `${provider.id}/${id}`,
        },
      ]
    return [
      {
        ...ConfigFiles.provider(files, global, provider.id, {
          provider: ["models", model.id, "id"],
          providers: ["models", model.id, "modelID"],
        }),
        value: id,
      },
    ]
  }

  function contextChecks(
    provider: Provider,
    model: Model,
    name: string,
    info: ServedModel.Info,
    native: Probe.Native | undefined,
  ): Check[] {
    const context = info.context ?? native?.context
    const limit = model.info?.limit
    // Without a limit in the config, ShiftCode goes by `/v1/models` and by what it knows of the servers it finds itself.
    const assumed = model.limited || (model.configured && info.context === undefined)
    const at = (field: string) => ["models", model.id, "limit", field]
    const where = (field: string) =>
      ConfigFiles.provider(files, global, provider.id, { provider: at(field), providers: at(field) })
    if (context === undefined) {
      const until = native ? " while the model isn't loaded" : ""
      const source = model.limited ? " from the config" : assumed ? "" : " until then"
      return [
        {
          check: "context",
          status: assumed && !model.limited ? "warn" : "ok",
          message: `${name}  not reported${until}; ${Product.title} assumes ${tokens(limit?.context)}${source}`,
          ...(assumed && !model.limited
            ? { fixes: [{ ...where("context"), hint: "to what the server really serves" }] }
            : {}),
        },
      ]
    }
    const needed = CORE_TOKENS + instructions
    const small = context < SMALL_CONTEXT || context < needed * 2
    const raise: Fix[] = [{ hint: raising(model.modelID, info, native) }]
    const why = `Core's prompt takes about ${tokens(CORE_TOKENS)}${instructions ? ` and the project's instructions about ${tokens(instructions)}` : ""}`
    const warning: Check[] = small
      ? [
          {
            check: "context",
            status: "warn",
            message: `${name}  ${tokens(context)} ${context <= needed ? "can't hold a request" : "is small for an agent"}: ${why}`,
            fixes: raise,
          },
        ]
      : []
    if (assumed && limit && limit.context > context)
      return [
        {
          check: "context",
          status: "fail",
          message: `${name}  the server serves ${tokens(context)}, but ${Product.title} assumes ${tokens(limit.context)}`,
          fixes: [
            { ...where("context"), value: context },
            ...(limit.input !== undefined && limit.input >= context ? [{ ...where("input"), remove: true }] : []),
          ],
        },
        ...warning,
      ]
    if (small) return warning
    const rest =
      assumed && limit && limit.context < context ? `, of which ${Product.title} uses ${tokens(limit.context)}` : ""
    return [{ check: "context", status: "ok", message: `${name}  ${tokens(context)} served${rest}` }]
  }

  function unlistedCheck(item: (typeof running)[number]): Check {
    const count = item.listing.models.length
    if (!count) return { check: "server", status: "warn", message: `${item.origin}  runs, but has no models` }
    return {
      check: "server",
      status: "warn",
      message: `${item.origin}  serves ${plural(count, "model")} that ${Product.title} doesn't list`,
      fixes: [
        {
          hint: `${Product.title} looks every 30 seconds and leaves out servers that don't report a context; add it under provider in ${global}`,
        },
      ],
    }
  }

  function nothingRunning(): Check[] {
    if (running.length || listings.some((item) => item.type !== "failed")) return []
    if (invalidAddresses().length) return []
    const chosen = selected ?? input.automatic
    const cloud = input.models.some(
      (item) => item.providerID === chosen?.providerID && item.id === chosen.id && remote(item),
    )
    return [
      {
        check: "server",
        status: cloud ? "warn" : "fail",
        message: `no model server is running; looked for ${known.map((item) => `${item.name} (${new URL(item.origin).port})`).join(", ")}${providers.length ? " and the configured ones" : ""}`,
        fixes: known.map((item) => ({ hint: `start ${item.name}: ${item.start}` })),
      },
    ]
  }

  async function generated(): Promise<Check[]> {
    if (!input.tools && !input.speed) return []
    const wanted = selected ?? (input.automatic && { providerID: input.automatic.providerID, id: input.automatic.id })
    const server = servers.find((item) => item.provider.id === wanted?.providerID && item.listing)
    const model = server?.provider.models.find((item) => item.id === wanted?.id)
    if (!server?.listing || !model)
      return (["tools", "speed"] as const)
        .filter((check) => input[check])
        .map((check) => ({
          check,
          status: "fail",
          message: "not tried: the selected model isn't on a local server that answers",
        }))
    const target = {
      baseURL: server.listing.baseURL,
      model: model.modelID,
      headers: { ...server.provider.headers, ...lower(model.info?.headers) },
      body: model.info?.body,
      secrets: [...server.provider.secrets, ...Object.values(model.info?.headers ?? {}), ...strings(model.info?.body)],
    }
    const name = `${server.provider.id}/${model.id}`
    // One after the other, since a local server often handles one request at a time.
    const tools = input.tools ? [toolCheck(name, await Generate.tools(target))] : []
    const context = served(server.listing.models, model.modelID)?.context
    return [...tools, ...(input.speed ? [speedCheck(name, await Generate.speed(target, context))] : [])]
  }
}

function toolCheck(name: string, result: Generate.ToolResult): Check {
  if (result.type === "called")
    return { check: "tools", status: "ok", message: `${name}  answered with a structured tool call` }
  const parser = {
    hint: "turn on the server's tool parser: --jinja for llama.cpp, --enable-auto-tool-choice --tool-call-parser <name> for vLLM",
  }
  if (result.type === "text")
    return {
      check: "tools",
      status: "fail",
      message: `${name}  the tool call came back as text, so it can't run`,
      fixes: [parser],
    }
  if (result.type === "error")
    return { check: "tools", status: "fail", message: `${name}  ${result.message}`, fixes: [parser] }
  return {
    check: "tools",
    status: "fail",
    message: `${name}  ${
      {
        none: "answered without calling the tool",
        "cut-off": "used its whole answer before calling the tool",
        "bad-arguments": "called the tool, but its arguments don't fit",
      }[result.type]
    }`,
    fixes: [{ hint: "run this again; if it stays like this, use a model trained for tool calling" }],
  }
}

function speedCheck(name: string, result: Awaited<ReturnType<typeof Generate.speed>>): Check {
  if ("error" in result) return { check: "speed", status: "fail", message: `${name}  ${result.error}` }
  const { promptTokens: prompt, cachedTokens: cached } = result
  const share = prompt && cached !== undefined ? cached / prompt : undefined
  const [first, second] = result.firstTokenMs
  const parts = [
    share !== undefined
      ? `${Math.round(share * 100)}% of a repeated prompt from the cache (${tokens(cached)} of ${tokens(prompt)})`
      : "cache reuse not reported",
    ...(result.prefillTokensPerSecond ? [`reads ${speed(result.prefillTokensPerSecond)}`] : []),
    ...(result.decodeTokensPerSecond ? [`writes ${speed(result.decodeTokensPerSecond)}`] : []),
    ...(!result.prefillTokensPerSecond && first !== undefined && second !== undefined
      ? [`first token after ${seconds(first)}, then ${seconds(second)} with the same start`]
      : []),
  ]
  return {
    check: "speed",
    status: share !== undefined && share < 0.5 ? "warn" : "ok",
    message: `${name}  ${parts.join("; ")}`,
    measured: result,
    ...(share !== undefined && share < 0.5
      ? { fixes: [{ hint: "every step reads the conversation again; check the server's prompt cache settings" }] }
      : {}),
  }
}

/** Providers with a local address: those in the config, and those the ShiftCode server found by itself. */
function localProviders(input: Input): Provider[] {
  const ids = new Set([...configured(input.entries), ...input.models.map((model) => model.providerID)])
  return [...ids].flatMap((id): Provider[] => {
    const config = settings(input.entries, id)
    const listed = input.models.filter((model) => model.providerID === id)
    const own = listed.find((model) => LocalServer.isLocal(model.settings?.baseURL))
    const baseURL = own?.settings?.baseURL ?? config.baseURL
    if (typeof baseURL !== "string" || !LocalServer.isLocal(baseURL)) return []
    const url = new URL(baseURL)
    const key = [...config.env.map((name) => process.env[name]), own?.settings?.apiKey, config.apiKey].find(
      (value) => typeof value === "string" && value !== "",
    )
    const password = unescape(url.password)
    const login = url.username || url.password ? `${unescape(url.username)}:${password}` : undefined
    const headers = {
      ...(login ? { authorization: `Basic ${Buffer.from(login).toString("base64")}` } : {}),
      ...(typeof key === "string" ? { authorization: `Bearer ${key}` } : {}),
      ...lower(config.headers),
    }
    return [
      {
        id,
        baseURL,
        headers,
        secrets: [typeof key === "string" ? key : "", url.password, password, ...Object.values(headers)].filter(
          Boolean,
        ),
        models: [...new Set([...listed.map((model) => model.id), ...Object.keys(config.models)])].flatMap((modelID) => {
          const info = listed.find((model) => model.id === modelID)
          const entry = config.models[modelID]
          // Turned off in the config, so it is of no interest.
          if (!info && listed.length) return []
          return [
            {
              id: modelID,
              modelID: info?.modelID ?? entry?.modelID ?? modelID,
              info,
              configured: entry !== undefined,
              limited: entry?.limit?.context !== undefined,
            },
          ]
        }),
      },
    ]
  })
}

const configured = (entries: readonly ConfigEntry[]) => [
  ...new Set(entries.flatMap((entry) => (entry.type === "document" ? Object.keys(entry.info.providers ?? {}) : []))),
]

const usable = (value: string) => URL.canParse(value) && /^https?:$/.test(new URL(value).protocol)

/** Percent-encoding undone, leaving alone a `%` that isn't part of any, which `decodeURIComponent` refuses. */
const unescape = (value: string) =>
  value.replace(/(?:%[0-9a-f]{2})+/gi, (bytes) => Buffer.from(bytes.replaceAll("%", ""), "hex").toString())

/** Every text in a value from the config, any of which may be a key. */
const strings = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : value !== null && typeof value === "object"
      ? Object.values(value).flatMap(strings)
      : []

type Settings = {
  readonly baseURL?: unknown
  readonly apiKey?: unknown
  readonly env: readonly string[]
  readonly headers: Record<string, string>
  readonly models: Record<string, { readonly modelID?: string; readonly limit?: { readonly context?: number } }>
}

/** A provider's settings across all config documents, later ones first in rank. */
function settings(entries: readonly ConfigEntry[], id: string) {
  return entries.reduce<Settings>(
    (result, entry) => {
      const provider = entry.type === "document" ? entry.info.providers?.[id] : undefined
      if (!provider) return result
      return {
        baseURL: provider.settings?.baseURL ?? result.baseURL,
        apiKey: provider.settings?.apiKey ?? result.apiKey,
        env: [...result.env, ...(provider.env ?? [])],
        headers: { ...result.headers, ...provider.headers },
        models: Object.entries(provider.models ?? {}).reduce(
          (models, [name, model]) => ({
            ...models,
            [name]: { ...models[name], ...model, limit: { ...models[name]?.limit, ...model.limit } },
          }),
          result.models,
        ),
      }
    },
    { env: [], headers: {}, models: {} },
  )
}

export function selection(entries: readonly ConfigEntry[]) {
  const model = entries.findLast((entry) => entry.type === "document" && entry.info.model !== undefined)
  const value = model?.type === "document" ? model.info.model : undefined
  if (value === undefined) return
  if (typeof value !== "string") return { providerID: value.providerID, id: value.model }
  const name = value.split("#")[0]!
  return { providerID: name.slice(0, name.indexOf("/")), id: name.slice(name.indexOf("/") + 1) }
}

/** Roughly how many tokens the instruction files add to every request, by the usual four bytes each. */
async function instructionTokens(input: Input) {
  const directories = ConfigFiles.ancestors(input.directory)
  const end = directories.findIndex((item) => item === input.home || existsSync(path.join(item, ".git")))
  const project = end === -1 ? [input.directory] : directories.slice(0, end + 1)
  const files = [
    [path.join(input.config, "AGENTS.md"), path.join(input.home, ".claude", "CLAUDE.md")],
    ...project.map((item) => [path.join(item, "AGENTS.md"), path.join(item, "CLAUDE.md")]),
  ].flatMap((names) => names.find((name) => existsSync(name)) ?? [])
  const sizes = await Promise.all(files.map((file) => stat(file).then((item) => item.size)))
  return Math.round(sizes.reduce((total, size) => total + size, 0) / 4)
}

/** How to serve a longer context, in the words of the server that answered. */
function raising(id: string, info: ServedModel.Info, native: Probe.Native | undefined) {
  if (native?.fixed) return `set PARAMETER num_ctx ${GOOD_CONTEXT} in the model's Modelfile and create it again`
  if (native?.engine === "ollama") return `raise the context: OLLAMA_CONTEXT_LENGTH=${GOOD_CONTEXT} ollama serve`
  if (native?.engine === "lmstudio") return `raise the context: lms load ${id} --context-length ${GOOD_CONTEXT}`
  if (info.ownedBy === "llamacpp")
    return `raise the context: --ctx-size ${GOOD_CONTEXT}, which --parallel divides between its slots`
  if (info.ownedBy === "vllm") return `raise the context: --max-model-len ${GOOD_CONTEXT}`
  return `start the server with a context of ${tokens(GOOD_CONTEXT)} or more, if memory allows`
}

function served(models: readonly ServedModel.Info[], id: string) {
  // Ollama lists `name:latest` and accepts `name`.
  return models.find((item) => item.id === id) ?? models.find((item) => item.id === `${id}:latest`)
}

/** The candidate that is probably meant, ignoring case, the publisher in front of the name and the file ending. */
export function closest(id: string, candidates: readonly string[]) {
  const plain = (value: string) =>
    value
      .toLowerCase()
      .replace(/^.*\//, "")
      .replace(/\.gguf$/, "")
  const wanted = plain(id)
  const ranked = candidates
    .map((candidate) => ({ candidate, distance: distance(wanted, plain(candidate)) }))
    .toSorted((a, b) => a.distance - b.distance)
  return (
    ranked.find((item) => item.distance <= Math.max(2, wanted.length * 0.3)) ??
    ranked.find((item) => plain(item.candidate).includes(wanted) || wanted.includes(plain(item.candidate)))
  )?.candidate
}

/** Levenshtein distance. */
function distance(a: string, b: string) {
  return [...a].reduce(
    (row, char, i) =>
      [...b].reduce<number[]>(
        (next, other, j) => [...next, Math.min(row[j + 1]! + 1, next[j]! + 1, row[j]! + (char === other ? 0 : 1))],
        [i + 1],
      ),
    Array.from({ length: b.length + 1 }, (_, index) => index),
  )[b.length]!
}

/** Host and port, with every name for this machine the same. */
function address(value: string) {
  const url = new URL(value)
  const host = ["localhost", "[::1]", "0.0.0.0"].includes(url.hostname) ? "127.0.0.1" : url.hostname
  return `${host}:${url.port || (url.protocol === "https:" ? 443 : 80)}`
}

const lower = (headers: Record<string, string> | undefined) =>
  Object.fromEntries(Object.entries(headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]))
const tokens = (value: number | undefined) =>
  (value === undefined ? "an unknown number of" : value.toLocaleString("en-US")) + " tokens"
const speed = (value: number) => `${value < 10 ? value.toFixed(1) : Math.round(value).toLocaleString("en-US")} tokens/s`
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`
const some = (names: readonly string[]) =>
  names.slice(0, 4).join(", ") + (names.length > 4 ? ` and ${names.length - 4} more` : "")
