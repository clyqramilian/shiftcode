import { describe, expect, test } from "bun:test"
import { AIError, HttpContext } from "@opencode/ai/effect"
import { ModelRetry } from "@opencode/core/model-retry"
import { toSessionError } from "@opencode/core/session/to-session-error"
import { Clock, Duration, Effect } from "effect"
import { TestClock } from "effect/testing"
import { it } from "./lib/effect"

// shiftcode: how a model server on this machine fails, and how long ShiftCode waits for it.
const network = (code: string, url: string) =>
  new AIError({
    reason: new AIError.Network({ message: code, transport: "http", operation: "request", code, url }),
  })
const unavailable = (body: string, url = "http://127.0.0.1:8080/v1/chat/completions", retryAfterMs?: number) =>
  new AIError({
    reason: new AIError.Provider({
      problem: "internal",
      message: "Service unavailable",
      body,
      retryAfterMs,
      http: new HttpContext({ url, status: 503, headers: {} }),
    }),
  })
// What llama-server answers while it loads.
const loading = '{"error":{"message":"Loading model","type":"unavailable_error","code":503}}'

/** Fails the same way until the policy gives up. */
const waits = Effect.fnUntraced(function* (cause: AIError, local = true) {
  const decide = yield* ModelRetry.makePolicy(local)
  const started = yield* Clock.currentTimeMillis
  let retries = 0
  while (true) {
    const decision = yield* decide({ cause, retry: cause.isRetryable })
    if (!decision?.retry) return { retries, waited: (yield* Clock.currentTimeMillis) - started }
    retries++
    yield* TestClock.adjust(Duration.millis(decision.delay))
  }
})

describe("retrying a local server", () => {
  it.effect("gives up on a refused connection after three quick tries", () =>
    Effect.gen(function* () {
      const result = yield* waits(network("ECONNREFUSED", "http://127.0.0.1:8080/v1/chat/completions"))
      expect(result.retries).toBe(3)
      expect(result.waited).toBeLessThanOrEqual(5_000)
      expect((yield* waits(network("ECONNREFUSED", "https://api.example.com/v1"))).retries).toBe(10)
    }),
  )

  it.effect("doesn't wait an hour for a local name that doesn't resolve", () =>
    Effect.gen(function* () {
      expect((yield* waits(network("ENOTFOUND", "http://studio.local:8000/v1"))).retries).toBe(10)
      const cloud = yield* waits(network("ENOTFOUND", "https://api.example.com/v1"))
      expect(cloud.waited).toBeGreaterThanOrEqual(Duration.toMillis(ModelRetry.UNREACHABLE_WINDOW))
    }),
  )

  it.effect("keeps waiting while the server loads its model, and only then", () =>
    Effect.gen(function* () {
      const result = yield* waits(unavailable(loading))
      expect(result.waited).toBeGreaterThanOrEqual(Duration.toMillis(ModelRetry.LOADING_WINDOW))
      expect((yield* waits(unavailable('{"error":"server busy"}'))).retries).toBe(10)
      expect((yield* waits(unavailable(loading, "https://api.example.com/v1"))).retries).toBe(10)
    }),
  )

  it.effect("does not wait for a model that failed to load", () =>
    Effect.gen(function* () {
      for (const body of [
        '{"error":"Error loading model: CUDA out of memory"}',
        '{"error":{"message":"model failed to load: error loading weights (file not found)"}}',
        "No healthy upstream; loading 0 of 3",
      ])
        expect((yield* waits(unavailable(body))).retries).toBe(10)
      for (const body of ["Loading model", '{"error":"Stream owner model is loading, retry later"}'])
        expect((yield* waits(unavailable(body))).retries).toBeGreaterThan(50)
    }),
  )

  it.effect("waits as long as a loading server asks for", () =>
    Effect.gen(function* () {
      const decide = yield* ModelRetry.makePolicy(true)
      const cause = unavailable(loading, undefined, 60_000)
      expect(yield* decide({ cause, retry: true })).toMatchObject({ retry: true, delay: 60_000 })
    }),
  )

  it.effect("keeps upstream's schedules outside ShiftCode", () =>
    Effect.gen(function* () {
      expect((yield* waits(network("ECONNREFUSED", "http://127.0.0.1:8080/v1"), false)).retries).toBe(10)
      expect((yield* waits(unavailable(loading), false)).retries).toBe(10)
    }),
  )
})

test("says that nothing is listening instead of quoting the runtime", () => {
  const refused = network("ECONNREFUSED", "http://127.0.0.1:8080/v1/chat/completions")
  expect(toSessionError(refused, true)).toEqual({
    type: "provider.transport",
    message: "Nothing is listening at http://127.0.0.1:8080. Start the server or fix baseURL.",
  })
  expect(toSessionError(refused, false).message).toBe("ECONNREFUSED")
  expect(toSessionError(network("ECONNREFUSED", "https://api.example.com/v1"), true).message).toBe("ECONNREFUSED")
})
