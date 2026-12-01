// shiftcode: sessions of two turns each, with the per-step timings a llama.cpp server reports (or none, for cloud).
import type { SessionMessageInfo, TokenUsageTimings } from "@opencode/client"

export type PrefillFixtureID = "none" | "hit" | "cold" | "mixed"

export type PrefillFixture = {
  id: PrefillFixtureID
  title: string
  description: string
  /** What the session cost in dollars; only the cloud fixture has a price. */
  cost: number
  messages: SessionMessageInfo[]
}

type Step = {
  finish: "tool-calls" | "stop"
  input: number
  cached: number
  output: number
  timings?: TokenUsageTimings
}

const timings = (promptTokens: number, cachedTokens: number, promptRate: number, generatedTokens: number) => ({
  promptTokens,
  cachedTokens,
  promptMs: (promptTokens / promptRate) * 1000,
  generatedTokens,
  generationMs: (generatedTokens / 18) * 1000,
})

// The first turn reads the system prompt and tools cold, as every session's first request does.
const firstTurn: Step[] = [
  { finish: "tool-calls", input: 3888, cached: 0, output: 120, timings: timings(3888, 0, 140, 120) },
  { finish: "stop", input: 4300, cached: 3888, output: 240, timings: timings(412, 3888, 130, 240) },
]

const secondTurn: Record<PrefillFixtureID, Step[]> = {
  none: [
    { finish: "tool-calls", input: 4800, cached: 4300, output: 90 },
    { finish: "stop", input: 6200, cached: 4800, output: 310 },
  ],
  // llama.cpp reprocesses at least the last prompt token, so a full hit still reads a handful.
  hit: [
    { finish: "tool-calls", input: 4800, cached: 4540, output: 90, timings: timings(260, 4540, 120, 90) },
    { finish: "stop", input: 4950, cached: 4890, output: 310, timings: timings(60, 4890, 110, 310) },
  ],
  // The slot was reused by another request (a title, a second session), so the whole history is read again.
  cold: [
    { finish: "tool-calls", input: 11800, cached: 0, output: 90, timings: timings(11800, 0, 95, 90) },
    { finish: "stop", input: 12100, cached: 11800, output: 310, timings: timings(300, 11800, 110, 310) },
  ],
  // A large tool result is new prompt even when the history before it is cached.
  mixed: [
    { finish: "tool-calls", input: 4800, cached: 4540, output: 90, timings: timings(260, 4540, 120, 90) },
    { finish: "stop", input: 10900, cached: 4890, output: 310, timings: timings(6010, 4890, 75, 310) },
  ],
}

const fixtures: Omit<PrefillFixture, "messages">[] = [
  { id: "none", title: "No timings", description: "A cloud provider: no timings, so nothing is shown", cost: 0.0412 },
  {
    id: "hit",
    title: "Full cache hit",
    description: "Turn 2 reuses the whole prompt from the server's cache",
    cost: 0,
  },
  { id: "cold", title: "Cold miss", description: "Turn 2 reprocesses the whole history: the cache was lost", cost: 0 },
  { id: "mixed", title: "Mixed", description: "Turn 2 reuses the history but reads a large tool result", cost: 0 },
]

export const prefillFixtures: PrefillFixture[] = fixtures.map((fixture) => ({
  ...fixture,
  messages: session(fixture.id),
}))

function session(id: PrefillFixtureID): SessionMessageInfo[] {
  const first = id === "none" ? firstTurn.map((step) => ({ ...step, timings: undefined })) : firstTurn
  return [first, secondTurn[id]].flatMap((steps, turn) => {
    const start = turn * 300_000
    return [
      { id: `user-${turn}`, type: "user" as const, text: `Prompt ${turn + 1}`, time: { created: start } },
      ...steps.map((step, index) => assistant(`assistant-${turn}-${index}`, step, start + (index + 1) * 20_000)),
      { id: `idle-${turn}`, type: "idle" as const, outcome: "succeeded" as const, time: { created: start + 60_000 } },
    ]
  })
}

function assistant(id: string, step: Step, completed: number): SessionMessageInfo {
  return {
    id,
    type: "assistant",
    agent: "build",
    model: { providerID: "moeshift", id: "qwen-3.8-flash-next" },
    content: [{ type: "text", text: "…" }],
    finish: step.finish,
    cost: 0,
    tokens: {
      input: step.input - step.cached,
      output: step.output,
      reasoning: 0,
      cache: { read: step.cached, write: 0 },
    },
    timings: step.timings,
    time: { created: completed - 15_000, completed },
  }
}
