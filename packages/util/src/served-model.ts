export * as ServedModel from "./served-model.js"

import { isRecord } from "./record.js"

// shiftcode: what an OpenAI-compatible server says about the models it serves. Engines extend `GET /v1/models` in
// different ways and none is required to, so every field but the ID is optional and unknown means absent.

export type Info = {
  readonly id: string
  readonly ownedBy?: string
  /** The context the server really serves, never the model's trained maximum. */
  readonly context?: number
  readonly input?: readonly string[]
  /** Values the server accepts for `reasoning_effort`. */
  readonly efforts?: readonly string[]
  readonly tools?: boolean
  /** A cloud API's own model or price, so what lists it passes requests on instead of running models itself. */
  readonly cloud?: true
}

/** Models nobody can run themselves. A distilled or fine-tuned one carries such a name later in its own. */
const CLOUD_MODEL = /^(?:[^/]+\/)*(?:claude|gemini|chatgpt|gpt-\d|o\d(?:-|$))/i

export function list(body: unknown): readonly Info[] {
  if (!isRecord(body) || !Array.isArray(body.data)) return []
  return body.data.flatMap((item: unknown): Info[] => {
    if (!isRecord(item) || typeof item.id !== "string" || !item.id) return []
    const architecture = isRecord(item.architecture) ? item.architecture : {}
    const meta = isRecord(item.meta) ? item.meta : {}
    const reasoning = isRecord(item.reasoning) ? item.reasoning : {}
    // llama.cpp's `meta.n_ctx_train` is what the model could do, not what the server was started with.
    const context = count(item.context_length) ?? count(item.max_model_len) ?? count(meta.n_ctx)
    const input = strings(item.input_modalities) ?? strings(architecture.input_modalities)
    const efforts = strings(reasoning.efforts)
    const parameters = strings(item.supported_parameters)
    return [
      {
        id: item.id,
        ...(typeof item.owned_by === "string" && item.owned_by ? { ownedBy: item.owned_by } : {}),
        ...(context ? { context } : {}),
        ...(input ? { input } : {}),
        ...(efforts ? { efforts } : {}),
        ...(parameters ? { tools: parameters.includes("tools") } : {}),
        ...(isRecord(item.pricing) || CLOUD_MODEL.test(item.id) ? { cloud: true as const } : {}),
      },
    ]
  })
}

function count(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.floor(value) : undefined
}

function strings(value: unknown) {
  if (!Array.isArray(value)) return undefined
  const found = value.filter((item): item is string => typeof item === "string" && item.length > 0)
  return found.length > 0 ? found : undefined
}
