export * as Prefill from "./prefill"

// shiftcode: what a local model's turns cost in prompt processing, from the timings llama.cpp reports per step. On a
// local server prefill is the bottleneck, so these numbers stand in for the token and dollar counts of cloud models.
import type { SessionMessageInfo } from "@opencode/client"
import { SessionTurn } from "@opencode/util/session-turn"
import { Locale } from "./locale"

export type Totals = {
  /** Prompt tokens the server processed. */
  readonly promptTokens: number
  /** Prompt tokens it reused from its cache; undefined when no step reported them. */
  readonly cachedTokens?: number
  readonly promptMs: number
  readonly generatedTokens: number
  readonly generationMs: number
}

/** Timings summed over the assistant steps that report them, or undefined when none does (cloud providers). */
export function sum(messages: readonly SessionMessageInfo[]): Totals | undefined {
  const timings = messages.flatMap((message) =>
    message.type === "assistant" && message.timings ? [message.timings] : [],
  )
  if (timings.length === 0) return undefined
  const cached = timings.filter((item) => item.cachedTokens !== undefined)
  return {
    promptTokens: timings.reduce((total, item) => total + item.promptTokens, 0),
    cachedTokens: cached.length === 0 ? undefined : cached.reduce((total, item) => total + (item.cachedTokens ?? 0), 0),
    promptMs: timings.reduce((total, item) => total + item.promptMs, 0),
    generatedTokens: timings.reduce((total, item) => total + item.generatedTokens, 0),
    generationMs: timings.reduce((total, item) => total + item.generationMs, 0),
  }
}

/** Totals for the turn that `message` ends. */
export function turn(
  messages: readonly SessionMessageInfo[],
  message: SessionMessageInfo,
  options?: SessionTurn.Options,
) {
  return sum(SessionTurn.turnSteps(messages, message, options))
}

/** Share of the prompt served from the server's cache, as a whole percent. */
export function cachedPercent(totals: Totals) {
  if (totals.cachedTokens === undefined) return
  const prompt = totals.cachedTokens + totals.promptTokens
  return prompt === 0 ? undefined : Math.floor((totals.cachedTokens / prompt) * 100)
}

/**
 * `3.1K new · 92% cached · 14.0s prefill · 18 tok/s`. `short` keeps only prefill time and cache share, for narrow
 * places and session totals.
 */
export function format(totals: Totals, short = false) {
  const percent = cachedPercent(totals)
  const rate = totals.generationMs > 0 ? totals.generatedTokens / (totals.generationMs / 1000) : undefined
  const parts = [
    short ? undefined : `${Locale.number(totals.promptTokens)} new`,
    percent === undefined ? undefined : `${percent}% cached`,
    `${Locale.duration(Math.round(totals.promptMs))} prefill`,
    short || rate === undefined ? undefined : `${Math.round(rate)} tok/s`,
  ]
  return parts.filter((part): part is string => part !== undefined).join(" · ")
}
