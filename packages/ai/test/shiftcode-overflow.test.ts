import { describe, expect, test } from "bun:test"
import { classifyProviderFailure } from "../src/provider-error.js"

// shiftcode: how local servers say that the prompt does not fit, which is what starts compaction.
const classify = (status: number | undefined, error: unknown) =>
  classifyProviderFailure({
    message: typeof error === "string" ? error : (error as { message: string }).message,
    status,
    rawBody: JSON.stringify({ error }),
  })._tag

describe("local servers' context overflow", () => {
  const full = "Context size has been exceeded."
  const lmstudio =
    "Trying to keep the first 9000 tokens when context the overflows. However, the model is loaded with context length of only 4096 tokens, which is not enough. Try to load the model with a larger context length, or provide a shorter input"
  test.each<[string, number | undefined, unknown]>([
    ["llama.cpp, full while generating", 500, { code: 500, message: full, type: "server_error" }],
    ["LM Studio, full while generating", undefined, { message: full }],
    ["LM Studio", 400, lmstudio],
    [
      "Ollama",
      400,
      {
        message:
          "the prompt is longer than the context length currently available to the model; shorten the prompt, adjust the context length in settings, or use a model with a longer context length",
        type: "invalid_request_error",
      },
    ],
    [
      "vLLM",
      400,
      {
        message:
          "The decoder prompt (length 9000) is longer than the maximum model length of 8192. Make sure that `max_model_len` is no smaller than the number of text tokens.",
        type: "BadRequestError",
        code: 400,
      },
    ],
    [
      "vLLM, no room for output",
      400,
      {
        message:
          "The decoder prompt (length 8192) plus the number of requested output tokens (at least 1) is longer than the maximum model length of 8192. Make sure that `max_model_len` is no smaller than the number of text tokens (prompt + requested output tokens).",
        type: "BadRequestError",
        code: 400,
      },
    ],
  ])("%s", (_, status, error) => {
    expect(classify(status, error)).toBe("ContextOverflow")
  })

  test("other server errors are not overflow", () => {
    expect(classify(500, "Compute error.")).toBe("Provider")
    expect(classify(500, "Failed to parse input at pos 12: Context size has been exceeded.")).toBe("Provider")
    expect(classify(500, lmstudio)).toBe("Provider")
    expect(classify(503, full)).toBe("Provider")
    expect(classify(503, "Loading model")).toBe("Provider")
    expect(classify(400, "stop sequence is longer than the maximum of 64 characters")).toBe("InvalidRequest")
  })
})
