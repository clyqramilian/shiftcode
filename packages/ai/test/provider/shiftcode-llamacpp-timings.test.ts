import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { ai } from "../../src/effect.js"
import { LLMClient } from "../../src/route.js"
import * as OpenAICompatibleChat from "../../src/protocols/openai-compatible-chat.js"
import { it } from "../lib/effect.js"
import { fixedResponse } from "../lib/http.js"
import { sseEvents } from "../lib/sse.js"

// shiftcode: llama.cpp's `timings` (prefill and generation measured by the server) reach `Usage.timings`.
const request = ai.request({
  model: OpenAICompatibleChat.route
    .with({ provider: "moeshift", endpoint: { baseURL: "http://127.0.0.1:8080/v1" } })
    .model({ id: "qwen" }),
  prompt: "Say hello.",
})

const delta = (content: string, finish: string | null = null) => ({
  choices: [{ index: 0, delta: { content }, finish_reason: finish }],
})

const generate = (...chunks: object[]) =>
  LLMClient.generate(request).pipe(Effect.provide(fixedResponse(sseEvents(...chunks))))

describe("llama.cpp timings", () => {
  it.effect("reads timings and cache_n from the final usage chunk", () =>
    Effect.gen(function* () {
      const response = yield* generate(delta("Hello"), delta("", "stop"), {
        choices: [],
        usage: {
          prompt_tokens: 4000,
          completion_tokens: 20,
          total_tokens: 4020,
          prompt_tokens_details: { cached_tokens: 3700 },
        },
        timings: {
          cache_n: 3700,
          prompt_n: 300,
          prompt_ms: 2500.5,
          prompt_per_second: 120,
          predicted_n: 20,
          predicted_ms: 1000,
          predicted_per_second: 20,
        },
      })

      expect(response.usage?.timings).toEqual({
        promptTokens: 300,
        promptMs: 2500.5,
        cachedTokens: 3700,
        generatedTokens: 20,
        generationMs: 1000,
      })
      // Token accounting is unchanged.
      expect(response.usage?.inputTokens).toBe(4000)
      expect(response.usage?.cacheReadInputTokens).toBe(3700)
    }),
  )

  it.effect("implies the cached tokens from older builds without cache_n", () =>
    Effect.gen(function* () {
      const response = yield* generate(delta("Hi", "stop"), {
        choices: [],
        usage: { prompt_tokens: 1000, completion_tokens: 5, total_tokens: 1005 },
        timings: { prompt_n: 1000, prompt_ms: 8000, predicted_n: 5, predicted_ms: 250 },
      })

      expect(response.usage?.timings?.cachedTokens).toBe(0)
      expect(response.usage?.timings?.promptTokens).toBe(1000)
    }),
  )

  it.effect("keeps timings sent before the usage chunk", () =>
    Effect.gen(function* () {
      const response = yield* generate(
        delta("Hi"),
        {
          ...delta("", "stop"),
          timings: { prompt_n: 1, prompt_ms: 40, cache_n: 999, predicted_n: 2, predicted_ms: 90 },
        },
        { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 2, total_tokens: 1002 } },
      )

      expect(response.usage?.inputTokens).toBe(1000)
      expect(response.usage?.timings).toEqual({
        promptTokens: 1,
        promptMs: 40,
        cachedTokens: 999,
        generatedTokens: 2,
        generationMs: 90,
      })
    }),
  )

  it.effect("leaves timings unset when the server reports none", () =>
    Effect.gen(function* () {
      const response = yield* generate(delta("Hi", "stop"), {
        choices: [],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      })

      expect(response.usage?.inputTokens).toBe(10)
      expect(response.usage?.timings).toBeUndefined()
    }),
  )
})
