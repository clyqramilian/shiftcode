export * as TokenUsage from "./token-usage.js"

import { Schema } from "effect"

export interface Info extends Schema.Schema.Type<typeof Info> {}
export const Info = Schema.Struct({
  input: Schema.Finite,
  output: Schema.Finite,
  reasoning: Schema.Finite,
  cache: Schema.Struct({
    read: Schema.Finite,
    write: Schema.Finite,
  }),
}).annotate({ identifier: "TokenUsage.Info" })

/** shiftcode: prefill and generation as a local server measured them. Cloud APIs report none. */
export interface Timings extends Schema.Schema.Type<typeof Timings> {}
export const Timings = Schema.Struct({
  /** Prompt tokens the server processed, without those it reused from its cache. */
  promptTokens: Schema.Finite,
  promptMs: Schema.Finite,
  generatedTokens: Schema.Finite,
  generationMs: Schema.Finite,
}).annotate({ identifier: "TokenUsage.Timings" })

export function total(tokens: Info) {
  return tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write
}
