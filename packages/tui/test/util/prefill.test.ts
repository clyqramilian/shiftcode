import { expect, test } from "bun:test"
import { Prefill } from "../../src/util/prefill"
import { prefillFixtures } from "../../src/feature-plugins/system/storybook/prefill.fixtures"

// shiftcode: per-turn and per-session prefill from llama.cpp timings, on the storybook fixtures.
const fixture = (id: string) => prefillFixtures.find((item) => item.id === id)!.messages
const turnEnds = (id: string) => {
  const messages = fixture(id)
  return messages.filter((message, index) => message.type === "assistant" && messages[index + 1]?.type === "idle")
}
const turnLabels = (id: string, short = false) => {
  const messages = fixture(id)
  return turnEnds(id).map((message) => {
    const totals = Prefill.turn(messages, message)
    return totals && Prefill.format(totals, short)
  })
}

test("shows nothing for a provider without timings", () => {
  expect(Prefill.sum(fixture("none"))).toBeUndefined()
  expect(turnLabels("none")).toEqual([undefined, undefined])
})

test("sums each turn's steps", () => {
  expect(turnLabels("hit")).toEqual([
    "4.3K new · 47% cached · 30.9s prefill · 18 tok/s",
    "320 new · 96% cached · 2.7s prefill · 18 tok/s",
  ])
  expect(turnLabels("cold")[1]).toBe("12.1K new · 49% cached · 2m 6s prefill · 18 tok/s")
  expect(turnLabels("mixed", true)[1]).toBe("60% cached · 1m 22s prefill")
})

test("sums the session", () => {
  const totals = Prefill.sum(fixture("hit"))!
  expect(totals.promptTokens).toBe(3888 + 412 + 260 + 60)
  expect(totals.cachedTokens).toBe(3888 + 4540 + 4890)
  expect(Prefill.format(totals, true)).toBe("74% cached · 33.7s prefill")
})

test("leaves the cache share out when no step reports it", () => {
  const totals = { promptTokens: 1000, promptMs: 8000, generatedTokens: 10, generationMs: 500 }
  expect(Prefill.cachedPercent(totals)).toBeUndefined()
  expect(Prefill.format(totals)).toBe("1.0K new · 8.0s prefill · 20 tok/s")
})

test("never rounds a partial hit up to 100%", () => {
  expect(
    Prefill.cachedPercent({ promptTokens: 1, cachedTokens: 9999, promptMs: 10, generatedTokens: 0, generationMs: 0 }),
  ).toBe(99)
})
