export * as LocalTurn from "./local-turn"

// shiftcode: what a turn cost on a local server, where the price is waiting rather than money. Everything comes from
// what the server reported (`tokens`, `timings`) or from the step's own timestamps; a number nobody measured is left out.
import type { SessionMessageAssistant, SessionMessageInfo } from "@opencode/client"
import { SessionTurn } from "@opencode/util/session-turn"
import { Locale } from "./locale"

/** Measurements of the turn `message` ends, or undefined when its server reported no timings, as cloud APIs do not. */
export function measure(
  messages: readonly SessionMessageInfo[],
  message: SessionMessageInfo,
  options: SessionTurn.Options = {},
) {
  const steps = SessionTurn.turnSteps(messages, message, options).filter(
    (step): step is SessionMessageAssistant => step.type === "assistant",
  )
  const timings = steps.flatMap((step) => (step.timings ? [step.timings] : []))
  if (timings.length === 0) return
  const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0)
  const first = steps[0]
  const promptMs = sum(timings.map((item) => item.promptMs))
  const fresh = sum(steps.map((step) => step.tokens?.input ?? 0))
  const cached = sum(steps.map((step) => step.tokens?.cache.read ?? 0))
  return {
    fresh,
    cachedPercent: SessionTurn.cacheHitPercent({ input: fresh, cache: { read: cached, write: 0 } }),
    /** Time to the first token of the turn's first response. */
    ttft: first?.time.firstToken === undefined ? undefined : Math.max(0, first.time.firstToken - first.time.created),
    prefillRate: promptMs > 0 ? sum(timings.map((item) => item.promptTokens)) / (promptMs / 1_000) : undefined,
    output: sum(steps.map((step) => (step.tokens?.output ?? 0) + (step.tokens?.reasoning ?? 0))),
  }
}

/** `3.1K new · 92% cached · TTFT 1.4s · prefill 470 tok/s · 812 out`, shortened on narrow terminals. */
export function format(turn: NonNullable<ReturnType<typeof measure>>, width: number) {
  if (width < 72) return
  const wide = width >= 120
  return [
    wide ? `${Locale.number(turn.fresh)} new` : undefined,
    turn.cachedPercent === undefined ? undefined : `${turn.cachedPercent}% cached`,
    turn.ttft === undefined ? undefined : `TTFT ${(turn.ttft / 1_000).toFixed(1)}s`,
    wide && turn.prefillRate !== undefined ? `prefill ${Math.round(turn.prefillRate)} tok/s` : undefined,
    wide ? `${Locale.number(turn.output)} out` : undefined,
  ]
    .filter((part): part is string => part !== undefined)
    .join(" · ")
}
