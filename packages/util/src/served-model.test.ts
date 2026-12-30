import { expect, test } from "bun:test"
import { ServedModel } from "./served-model.js"

test("reads what each engine says it serves", () => {
  expect(
    ServedModel.list({
      object: "list",
      data: [
        // Splash 1.9.2, server/server.py `_models`.
        {
          id: "splash",
          owned_by: "splash",
          max_model_len: 131072,
          context_length: 131072,
          vision: true,
          input_modalities: ["text", "image", "pdf"],
          reasoning: { thinks: true, efforts: ["low", "medium", "high"], default: "medium" },
        },
        // llama-server, server-context.cpp `get_res_model_info`. The trained length is not what it serves.
        {
          id: "llama",
          owned_by: "llamacpp",
          architecture: { input_modalities: ["text"], output_modalities: ["text"] },
          meta: { n_ctx: 16384, n_ctx_train: 262144 },
        },
        // vLLM and SGLang.
        { id: "vllm", owned_by: "vllm", max_model_len: 32768 },
        { id: "openrouter-shaped", context_length: 8192, supported_parameters: ["tools", "seed"] },
      ],
    }),
  ).toEqual([
    {
      id: "splash",
      ownedBy: "splash",
      context: 131072,
      input: ["text", "image", "pdf"],
      efforts: ["low", "medium", "high"],
    },
    { id: "llama", ownedBy: "llamacpp", context: 16384, input: ["text"] },
    { id: "vllm", ownedBy: "vllm", context: 32768 },
    { id: "openrouter-shaped", context: 8192, tools: true },
  ])
})

test("leaves out what a server doesn't say, and never reports the trained length", () => {
  expect(
    ServedModel.list({
      data: [
        { id: "loading", owned_by: "llamacpp", meta: null },
        { id: "trained-only", meta: { n_ctx_train: 262144 } },
        { id: "zero", context_length: 0, max_model_len: 4096.7 },
        { id: "no-reasoning", reasoning: { thinks: null, efforts: [], default: null } },
        { id: "odd", context_length: "8192", input_modalities: "text", reasoning: { efforts: [1, "low"] } },
        { id: "" },
        { name: "no id" },
        null,
      ],
    }),
  ).toEqual([
    { id: "loading", ownedBy: "llamacpp" },
    { id: "trained-only" },
    { id: "zero", context: 4096 },
    { id: "no-reasoning" },
    { id: "odd", efforts: ["low"] },
  ])
  for (const body of [undefined, null, "text", [], {}, { data: {} }]) expect(ServedModel.list(body)).toEqual([])
})

test("recognizes cloud APIs by a price or a model nobody can run, not by the vendor of an open model", () => {
  const cloud = (item: Record<string, unknown>) => ServedModel.list({ data: [item] })[0]?.cloud
  for (const id of ["anthropic/claude-sonnet-5", "gpt-5.5", "openai/o3", "openrouter/google/gemini-3-pro"])
    expect(cloud({ id })).toBe(true)
  expect(cloud({ id: "qwen/qwen3-coder", pricing: { prompt: "0.0000002" } })).toBe(true)
  for (const id of ["openai/gpt-oss-20b", "google/gemma-3-27b-it", "qwen3-claude-distill", "olmo-2", "Qwen/Qwen3-8B"])
    expect(cloud({ id })).toBeUndefined()
})
