import { expect, test } from "bun:test"
import type { SessionMessageInfo } from "@opencode/client"
import { LocalTurn } from "../../src/util/local-turn"

const step = (id: string, created: number, extra: object) =>
  ({
    id,
    type: "assistant",
    agent: "core",
    model: { providerID: "local", id: "m" },
    content: [],
    time: { created, firstToken: created + 1_400, streamed: created + 3_000, completed: created + 3_100 },
    tokens: { input: 1_500, output: 300, reasoning: 100, cache: { read: 500, write: 0 } },
    timings: { promptTokens: 1_500, promptMs: 3_000, generatedTokens: 400, generationMs: 6_000 },
    ...extra,
  }) as unknown as SessionMessageInfo
const user = { id: "u", type: "user", text: "go", time: { created: 0 } } as unknown as SessionMessageInfo
const later = step("b", 5_000, {
  tokens: { input: 100, output: 50, reasoning: 0, cache: { read: 1_900, write: 0 } },
  timings: { promptTokens: 100, promptMs: 200, generatedTokens: 50, generationMs: 800 },
})

test("sums a turn's steps from what the server reported", () => {
  const messages = [user, step("a", 100, {}), later]
  const turn = LocalTurn.measure(messages, later)
  expect(turn).toEqual({ fresh: 1_600, cachedPercent: 60, ttft: 1_400, prefillRate: 500, output: 450 })
  expect(LocalTurn.format(turn!, 160)).toBe("1.6K new · 60% cached · TTFT 1.4s · prefill 500 tok/s · 450 out")
  expect(LocalTurn.format(turn!, 90)).toBe("60% cached · TTFT 1.4s")
  expect(LocalTurn.format(turn!, 60)).toBeUndefined()
})

test("shows nothing for a server without timings, and leaves out what was not measured", () => {
  const cloud = step("c", 0, { timings: undefined })
  expect(LocalTurn.measure([user, cloud], cloud)).toBeUndefined()
  const old = step("d", 0, { time: { created: 0, completed: 9 } })
  expect(LocalTurn.format(LocalTurn.measure([user, old], old)!, 160)).not.toContain("TTFT")
})
