export * as LocalServer from "./local-server.js"

import { Product } from "./product.js"

// shiftcode: tells model servers on this machine or the local network from cloud APIs. Nothing here knows which
// inference engine is behind the address.

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "0.0.0.0"])

/** RFC 1918, link-local and carrier-grade NAT (which Tailscale uses) IPv4 ranges. */
const PRIVATE_V4 = /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/
/** Unique-local and link-local IPv6, as `URL.hostname` prints them. */
const PRIVATE_V6 = /^\[(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/

export function isLocal(baseURL: unknown) {
  if (typeof baseURL !== "string" || !URL.canParse(baseURL)) return false
  // `localhost:8080/v1` parses too, with `localhost:` as its scheme.
  if (!/^https?:$/.test(new URL(baseURL).protocol)) return false
  const host = new URL(baseURL).hostname
  if (LOOPBACK.has(host)) return true
  if (/^[\d.]+$/.test(host)) return host.startsWith("127.") || PRIVATE_V4.test(host)
  if (host.startsWith("[")) return PRIVATE_V6.test(host)
  // A name without a dot resolves on the local network only.
  return !host.includes(".") || /\.(local|lan|internal|ts\.net)$/.test(host)
}

type Candidate = {
  readonly settings?: Readonly<Record<string, unknown>>
  readonly canonical?: string
}

/** The `canonical` provider of a model that a local server passes on to a cloud, such as Ollama's `:cloud` models. */
export const CLOUD = "cloud"

/**
 * Whether a model may be used without anyone choosing it. In ShiftCode only one that runs on a local server may, so a
 * missing, mistyped or not yet loaded model never sends a prompt to a cloud model by accident.
 */
export function automatic(model: Candidate, localOnly = Product.shiftcode) {
  return !localOnly || (isLocal(model.settings?.baseURL) && model.canonical !== CLOUD)
}

/**
 * The model to use when nobody chose one: in ShiftCode the first local one that can call tools. Some servers never say
 * whether a model can, so without one the first local model has to do.
 */
export function pick<M extends Candidate & { readonly capabilities: { readonly tools: boolean } }>(
  models: readonly M[],
  localOnly = Product.shiftcode,
) {
  const usable = models.filter((model) => automatic(model, localOnly))
  return (localOnly ? usable.find((model) => model.capabilities.tools) : undefined) ?? usable[0]
}

/** Providers that appear by themselves while their server runs. A configured one is just as absent while it doesn't. */
const DETECTED = new Map([
  ["ollama", "Ollama"],
  ["lmstudio", "LM Studio"],
  ["vllm", "vLLM"],
  ["local-8080", "The server on port 8080"],
  ["local-8000", "The server on port 8000"],
])

/** What to do when no model was found at all. */
export const NO_MODEL_HELP =
  "Ollama, LM Studio and vLLM are found while they run, and so is any OpenAI-compatible server on port 8080 or 8000. " +
  `\`${Product.name} doctor\` explains what is wrong.`

/**
 * What to say after "this model is unavailable". `listed` are the models of the same provider, or undefined when no
 * provider has that name. Nothing is said about a provider that is unknown.
 */
export function unavailableHint(
  model: { readonly providerID: string; readonly id: string },
  listed?: readonly string[],
) {
  if (listed && listed.length > 0) {
    const shown = listed.toSorted((a, b) => shared(b, model.id) - shared(a, model.id) || a.localeCompare(b)).slice(0, 5)
    const more = listed.length - shown.length
    return `${model.providerID} has ${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}.`
  }
  const name = DETECTED.get(model.providerID)
  if (name) return `${name} isn't running or has no models. \`${Product.name} doctor\` explains what is wrong.`
  if (listed) return `${model.providerID} lists no models. \`${Product.name} doctor\` explains what is wrong.`
  return undefined
}

/** Length of the common start, which puts the closest names first: a typo or another tag comes late in a model's name. */
function shared(a: string, b: string) {
  const index = [...a].findIndex((char, index) => char.toLowerCase() !== b[index]?.toLowerCase())
  return index === -1 ? a.length : index
}
