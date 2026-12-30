export * as ModelRetry from "./model-retry.js"

import { AIError } from "@opencode/ai/effect"
import { LocalServer } from "@opencode/util/local-server"
import { Product } from "@opencode/util/product"
import { Clock, Duration, Effect, Pull, Schedule } from "effect"

interface Input {
  readonly cause: AIError
  readonly retry: boolean
}

/** Bound provider-requested delays so a hostile or buggy retry-after cannot stall a call for hours. */
const RETRY_AFTER_MAX = Duration.toMillis("15 minutes")

const retryAfter = (input: Input) => {
  if (input.cause.reason._tag === "RateLimit" || input.cause.reason._tag === "Provider")
    return input.cause.reason.retryAfterMs === undefined
      ? undefined
      : Math.min(input.cause.reason.retryAfterMs, RETRY_AFTER_MAX)
  return undefined
}

// Exponential from 2s capped at 10s per gap, for 10 retries: 2, 4, 8, then 10 × 7, about 84s of
// waiting when every attempt fails (67–101s with jitter). `min` takes the faster schedule, so the
// cap applies per gap; `max` with `recurs` bounds the count.
const schedule = Schedule.max([
  Schedule.min([Schedule.exponential("2 seconds"), Schedule.spaced("10 seconds")]),
  Schedule.recurs(10),
]).pipe(
  Schedule.jittered,
  Schedule.setInputType<Input>(),
  Schedule.modifyDelay(({ input, duration: delay }) => {
    const minimum = retryAfter(input)
    const duration = minimum === undefined ? delay : Duration.max(delay, Duration.millis(minimum))
    return Effect.succeed(Duration.millis(Math.ceil(Duration.toMillis(duration))))
  }),
)

// This machine has no network path to the provider: the host name didn't resolve, or there is no route or interface.
// While that lasts every attempt fails before reaching the provider, and the outage behind it (a router restart, a
// dropped VPN, a laptop between networks) usually outlasts the general allowance, so these retry on their own budget:
// exponential from 2s capped at 30s per gap, for up to an hour after the first one. A refused connection is left out:
// something answered, so it is the server's state.
const UNREACHABLE_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ENETDOWN"])
export const UNREACHABLE_WINDOW = Duration.hours(1)
const UNREACHABLE_GAP_MAX = 30_000

/** Whether the failure says this machine has no network path to the provider's host. */
export const isUnreachable = (error: AIError) =>
  error.reason._tag === "Network" && error.reason.code !== undefined && UNREACHABLE_CODES.has(error.reason.code)

// A certificate failure is permanent until the trust store changes, so another attempt cannot fix it.
const CERTIFICATE_FAILURE =
  /(?:ERR_CERT_|ERR_TLS_CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|CERT_SIGNATURE_FAILURE|CERT_REVOKED|HOSTNAME_MISMATCH|UNKNOWN_CA|certificate verify failed|self[ -]signed certificate)/i

/** Whether the failure is certificate validation that another attempt cannot fix. */
export const isCertificateFailure = (reason: AIError["reason"]) =>
  reason._tag === "Network" && CERTIFICATE_FAILURE.test(`${reason.code ?? ""} ${reason.message}`)

const unreachableSchedule = Schedule.max([
  Schedule.min([Schedule.exponential("2 seconds"), Schedule.spaced(Duration.millis(UNREACHABLE_GAP_MAX))]),
  Schedule.during(UNREACHABLE_WINDOW),
]).pipe(
  Schedule.jittered,
  Schedule.setInputType<Input>(),
  // Jitter scales the capped gap by up to 1.2, so cap it again after.
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.millis(Math.min(Math.ceil(Duration.toMillis(duration)), UNREACHABLE_GAP_MAX))),
  ),
)

// shiftcode: a model server on this machine or network fails for other reasons than a cloud API. Refused means nobody
// started it, so a few quick tries are enough to bridge a restart. While it loads a model it answers 503, and a large
// model on a slow disk takes minutes. If loading fails, the server exits and the next attempt is refused.
const REFUSED_CODES = new Set(["ECONNREFUSED", "ConnectionRefused"])
export const LOADING_WINDOW = Duration.minutes(15)
// Not "Error loading model: CUDA out of memory", which is a 503 too, but waiting doesn't fix it.
const LOADING = /^\s*loading model\b|"(?:message|error|detail)"\s*:\s*"loading model\b|\bis (?:still )?loading\b/i

export const localFailure = (error: AIError) => {
  const reason = error.reason
  if (reason._tag === "Network") {
    if (reason.code === undefined || !LocalServer.isLocal(reason.url)) return undefined
    if (REFUSED_CODES.has(reason.code)) return "refused"
    return UNREACHABLE_CODES.has(reason.code) ? "unreachable" : undefined
  }
  if (reason.http?.status !== 503 || !LocalServer.isLocal(reason.http.url)) return undefined
  return LOADING.test(reason.body ?? reason.message) ? "loading" : undefined
}

const refusedSchedule = Schedule.max([Schedule.exponential("500 millis"), Schedule.recurs(3)]).pipe(
  Schedule.setInputType<Input>(),
)

const loadingSchedule = Schedule.max([
  Schedule.min([Schedule.exponential("2 seconds"), Schedule.spaced("10 seconds")]),
  Schedule.during(LOADING_WINDOW),
]).pipe(
  Schedule.setInputType<Input>(),
  Schedule.modifyDelay(({ input, duration }) =>
    Effect.succeed(Duration.max(duration, Duration.millis(retryAfter(input) ?? 0))),
  ),
)

// A timed-out attempt already waited minutes before failing, so the general allowance would let a
// dead provider hold a call for most of an hour. Cap those attempts well below it.
const MAX_TIMEOUT_RETRIES = 3

/** `local` turns on the schedules for local servers, as in ShiftCode builds. */
export const makePolicy = Effect.fnUntraced(function* (local: boolean) {
  const step = yield* Schedule.toStep(schedule)
  const unreachable = yield* Schedule.toStep(unreachableSchedule)
  const refused = yield* Schedule.toStep(refusedSchedule)
  const loading = yield* Schedule.toStep(loadingSchedule)
  const select = (input: Input) => {
    const failure = local && input.retry ? localFailure(input.cause) : undefined
    if (failure === "refused") return refused
    if (failure === "loading") return loading
    // A local name that doesn't resolve is more likely wrong or switched off than an outage that will pass.
    if (failure === "unreachable") return step
    // Unreachable failures don't spend the general allowance, so a flaky link that also drops streams keeps it.
    return input.retry && isUnreachable(input.cause) ? unreachable : step
  }
  let attempt = 1
  let timeouts = 0
  return (input: Input) =>
    Effect.gen(function* () {
      if (isCertificateFailure(input.cause.reason)) return undefined
      const now = yield* Clock.currentTimeMillis
      const next = yield* select(input)(now, input).pipe(Pull.catchDone(() => Effect.succeed(undefined)))
      if (!next) return undefined
      const [, duration] = next
      attempt++
      if (input.cause.reason._tag === "Timeout") timeouts++
      return {
        attempt,
        delay: Math.ceil(Duration.toMillis(duration)),
        retry: input.retry && timeouts <= MAX_TIMEOUT_RETRIES,
      }
    })
})

export const policy = makePolicy(Product.shiftcode)

/** Retry a buffered model call from scratch; failed attempts never contribute to its returned output. */
export const retry = <A, R>(effect: Effect.Effect<A, AIError, R>) =>
  Effect.gen(function* () {
    const decide = yield* policy
    while (true) {
      const result = yield* Effect.result(effect)
      if (result._tag === "Success") return result.success
      const decision = yield* decide({ cause: result.failure, retry: result.failure.isRetryable })
      if (!decision?.retry) return yield* result.failure
      yield* Effect.sleep(Duration.millis(decision.delay))
    }
  })

// One-shot generations (stateless text, images, decisions) can be billed per attempt, so they retry only failures
// the provider never ran, a few times, with the same backoff and retry-after handling.
const ONE_SHOT_RETRIES = 3
// Only codes that fail before a connection exists: a dropped interface or route can also fail a response already being read.
const NOT_SENT_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"])

const notRun = (error: AIError) => {
  if (error.reason._tag === "ContentFilter") return false
  if (error.reason.http !== undefined && error.reason.http.status >= 400) {
    const hint = error.reason.http.headers["x-should-retry"]
    if (hint === "true" || hint === "false") return hint === "true"
  }
  const reason = error.reason
  if (reason._tag === "RateLimit") return true
  if (reason._tag === "Provider") return reason.http?.status === 503 || reason.http?.status === 529
  if (reason._tag === "Network")
    return reason.delivery === "not-sent" || (reason.code !== undefined && NOT_SENT_CODES.has(reason.code))
  return false
}

/** Retry a one-shot call only when the provider clearly didn't run it: rate limits, overload, unreachable hosts. */
export const retryOneShot = <A, R>(effect: Effect.Effect<A, AIError, R>) =>
  Effect.gen(function* () {
    const decide = yield* policy
    let retries = 0
    while (true) {
      const result = yield* Effect.result(effect)
      if (result._tag === "Success") return result.success
      const decision = yield* decide({ cause: result.failure, retry: notRun(result.failure) })
      if (!decision?.retry || retries++ >= ONE_SHOT_RETRIES) return yield* result.failure
      yield* Effect.sleep(Duration.millis(decision.delay))
    }
  })
