export * as LocalServer from "./local-server.js"

import type { RuntimeInfo } from "./model.js"
import { Provider } from "./provider.js"

/**
 * shiftcode: release defaults for model servers on this machine, applied by the model resolver.
 *
 * MoEShift (like llama.cpp) sends no response headers until the first result of a request is ready, so reading a
 * long uncached prompt is silent for minutes. opencode's 5-minute header limit then aborts the read and its retries
 * start it over, so a prompt over about 40,000 tokens never completes. A loopback server is ours: wait for it.
 */
export function isLoopback(baseURL: unknown) {
  if (typeof baseURL !== "string" || !URL.canParse(baseURL)) return false
  const host = new URL(baseURL).hostname
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]"
}

/** Drops the header timeout for a loopback provider unless its settings name one. */
export function timeouts(model: RuntimeInfo): RuntimeInfo {
  if (!isLoopback(model.settings?.baseURL) || model.settings?.headerTimeout !== undefined) return model
  return { ...model, settings: { ...model.settings, headerTimeout: false } }
}

const COMPATIBLE = new Set(["@opencode/ai/providers/openai-compatible", "@ai-sdk/openai-compatible"])

/**
 * Asks a loopback OpenAI-compatible server to stream `prompt_progress` chunks while it reads the prompt, which also
 * makes it send headers at once. `return_progress` in the model or provider options (model first) wins; servers
 * that don't know the field ignore it.
 */
export function progress(model: RuntimeInfo): RuntimeInfo {
  if (!isLoopback(model.settings?.baseURL) || !COMPATIBLE.has(Provider.packageName(model.package) ?? "")) return model
  const configured = model.body?.return_progress ?? model.settings?.return_progress
  return { ...model, body: { ...model.body, return_progress: typeof configured === "boolean" ? configured : true } }
}
