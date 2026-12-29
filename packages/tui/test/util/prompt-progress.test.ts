import { expect, test } from "bun:test"
import { promptProgress, promptProgressText } from "../../src/util/prompt-progress"

// 48,000 tokens with 2,000 cached; 23,000 of the 46,000 to read took 165.6 s (139 tokens/s).
const halfway = { total: 48_000, cache: 2_000, processed: 25_000, time: 165_600, received: 1_000_000 }

test("counts tokens read without the cached ones and estimates the time left from the rate so far", () => {
  expect(promptProgress(halfway, halfway.received)).toEqual({
    read: 23_000,
    toRead: 46_000,
    percent: 50,
    remaining: 165_600,
  })
  expect(promptProgressText(halfway, halfway.received)).toBe("Prompt 23.0K/46.0K · 50% · 2m 46s left")
})

test("counts the time left down between updates and stops at zero", () => {
  expect(promptProgressText(halfway, halfway.received + 120_000)).toBe("Prompt 23.0K/46.0K · 50% · 46s left")
  expect(promptProgress(halfway, halfway.received + 600_000).remaining).toBe(0)
})

test("the first update has no rate yet, so no time left", () => {
  const first = { total: 9_000, cache: 3_000, processed: 3_000, time: 0, received: 0 }
  expect(promptProgress(first, 5_000)).toEqual({ read: 0, toRead: 6_000, percent: 0, remaining: undefined })
  expect(promptProgressText(first, 5_000)).toBe("Prompt 0/6.0K · 0%")
})

test("a fully cached prompt reads as done", () => {
  const cached = { total: 4_000, cache: 4_000, processed: 4_000, time: 0, received: 0 }
  expect(promptProgressText(cached, 0)).toBe("Prompt 0/0 · 100%")
})

test("drops detail to fit the width it is given", () => {
  expect(promptProgressText(halfway, halfway.received, 38)).toBe("Prompt 23.0K/46.0K · 50% · 2m 46s left")
  expect(promptProgressText(halfway, halfway.received, 37)).toBe("Prompt 50% · 2m 46s left")
  expect(promptProgressText(halfway, halfway.received, 23)).toBe("50% · 2m 46s left")
  expect(promptProgressText(halfway, halfway.received, 16)).toBe("50%")
  expect(promptProgressText(halfway, halfway.received, 2)).toBeUndefined()
})
