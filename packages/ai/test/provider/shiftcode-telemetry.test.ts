import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { ai } from "../../src/effect.js"
import * as OpenAICompatible from "../../src/providers/openai-compatible.js"
import { it } from "../lib/effect.js"
import { fixedResponse } from "../lib/http.js"
import { generateResponse } from "../lib/response.js"
import { sseEvents } from "../lib/sse.js"

// shiftcode: llama.cpp's stream extensions, which Splash and other local servers also send.
const request = ai.request({
  model: OpenAICompatible.openaiCompatible({ baseURL: "http://127.0.0.1:8000/v1", apiKey: "local" }).model("m"),
  prompt: "Say hello.",
})
const delta = (content: string, finish: string | null = null) => ({
  choices: [{ index: 0, delta: { content }, finish_reason: finish }],
})
const timings = { prompt_n: 300, prompt_ms: 2500.5, predicted_n: 20, predicted_ms: 1000, cache_n: 3700, draft_n: 4 }
const usage = {
  prompt_tokens: 4000,
  completion_tokens: 20,
  total_tokens: 4020,
  prompt_tokens_details: { cached_tokens: 3700 },
}
const respond = (...chunks: object[]) =>
  generateResponse(request).pipe(Effect.provide(fixedResponse(sseEvents(...chunks))))

describe("local server telemetry", () => {
  const measured = { promptTokens: 300, promptMs: 2500.5, generatedTokens: 20, generationMs: 1000 }

  it.effect("keeps timings whether they come with usage or before it", () =>
    Effect.gen(function* () {
      const together = yield* respond(delta("Hi"), delta("", "stop"), { choices: [], usage, timings })
      const before = yield* respond(delta("Hi"), { ...delta("", "stop"), timings }, { choices: [], usage })
      for (const finish of [together, before]) {
        expect(finish.usage?.timings).toEqual(measured)
        expect(finish.usage?.inputTokens).toBe(4000)
      }
    }),
  )

  it.effect("reports nothing it was not told", () =>
    Effect.gen(function* () {
      const silent = yield* respond(delta("Hi", "stop"), { choices: [], usage })
      const partial = yield* respond(delta("Hi", "stop"), { choices: [], usage, timings: { prompt_n: 3 } })
      expect(silent.usage?.timings).toBeUndefined()
      expect(partial.usage?.timings).toBeUndefined()
      expect(partial.usage?.inputTokens).toBe(4000)
    }),
  )

  it.effect("streams prompt progress before output and ignores a malformed one", () =>
    Effect.gen(function* () {
      const response = yield* respond(
        { ...delta(""), prompt_progress: { total: 4000, cache: 1000, processed: 2000, time_ms: 900 } },
        { ...delta(""), prompt_progress: { total: "many" } },
        delta("Hi", "stop"),
        { choices: [], usage },
      )
      expect(response.events.filter((event) => event.type === "prompt-progress")).toEqual([
        { type: "prompt-progress", total: 4000, cache: 1000, processed: 2000, timeMs: 900 },
      ])
    }),
  )
})
