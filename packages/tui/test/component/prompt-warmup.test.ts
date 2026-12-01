import { afterEach, beforeEach, expect, jest, test } from "bun:test"
import {
  createWarmupScheduler,
  DEBOUNCE_MS,
  MIN_GROWTH,
  MIN_INTERVAL_MS,
  type WarmupResult,
} from "../../src/component/prompt/warmup"

beforeEach(() => {
  jest.useFakeTimers()
  jest.setSystemTime(new Date("2026-12-01T12:00:00Z"))
})
afterEach(() => jest.useRealTimers())

const scheduler = (...results: WarmupResult[]) => {
  const sent: string[] = []
  const warmup = createWarmupScheduler(async (draft) => {
    sent.push(draft)
    return results.shift() ?? { started: true }
  })
  return { sent, warmup }
}
const long = (text: string) => text.padEnd(MIN_GROWTH, ".")

test("warms at once when the session becomes idle, and again after each busy period", () => {
  const { sent, warmup } = scheduler()
  warmup.setActive(true, "local/model")
  expect(sent).toEqual([""])
  warmup.setActive(true, "local/model")
  expect(sent).toEqual([""])

  warmup.setActive(false, "local/model")
  jest.advanceTimersByTime(MIN_INTERVAL_MS)
  warmup.setActive(true, "local/model")
  expect(sent).toEqual(["", ""])
})

test("warms a draft once typing pauses and it has grown enough", () => {
  const { sent, warmup } = scheduler()
  warmup.setActive(true, "local/model")
  jest.advanceTimersByTime(MIN_INTERVAL_MS)

  warmup.setDraft("short")
  jest.advanceTimersByTime(DEBOUNCE_MS * 2)
  expect(sent).toEqual([""])

  const draft = long("Fix the failing test")
  warmup.setDraft(draft.slice(0, -1))
  jest.advanceTimersByTime(DEBOUNCE_MS - 1)
  warmup.setDraft(draft)
  jest.advanceTimersByTime(DEBOUNCE_MS - 1)
  expect(sent).toEqual([""])
  jest.advanceTimersByTime(1)
  expect(sent).toEqual(["", draft])

  // Small additions after a warmup wait for more growth.
  warmup.setDraft(draft + " and run it")
  jest.advanceTimersByTime(MIN_INTERVAL_MS)
  expect(sent).toEqual(["", draft])
})

test("spaces warmups at least the minimum interval apart", () => {
  const { sent, warmup } = scheduler()
  warmup.setActive(true, "local/model")
  const draft = long("Paste")
  warmup.setDraft(draft)
  jest.advanceTimersByTime(DEBOUNCE_MS)
  expect(sent).toEqual([""])
  jest.advanceTimersByTime(MIN_INTERVAL_MS - DEBOUNCE_MS)
  expect(sent).toEqual(["", draft])
})

test("stops for a remote model, and tries again after a model change", async () => {
  const { sent, warmup } = scheduler({ started: false, reason: "remote" }, { started: false, reason: "remote" })
  warmup.setActive(true, "cloud/model")
  await Promise.resolve()
  warmup.setDraft(long("Draft"))
  jest.advanceTimersByTime(MIN_INTERVAL_MS * 2)
  expect(sent).toEqual([""])

  warmup.setActive(true, "local/model")
  expect(sent).toEqual(["", long("Draft")])
})

test("never warms while the session is busy", () => {
  const { sent, warmup } = scheduler()
  warmup.setActive(false, "local/model")
  warmup.setDraft(long("Draft"))
  jest.advanceTimersByTime(MIN_INTERVAL_MS * 2)
  expect(sent).toEqual([])
})

test("tries a draft again later when the server was busy", async () => {
  const { sent, warmup } = scheduler({ started: true }, { started: false, reason: "busy" })
  warmup.setActive(true, "local/model")
  jest.advanceTimersByTime(MIN_INTERVAL_MS)
  const draft = long("Paste")
  warmup.setDraft(draft)
  jest.advanceTimersByTime(DEBOUNCE_MS)
  expect(sent).toEqual(["", draft])
  await Promise.resolve()
  await Promise.resolve()
  jest.advanceTimersByTime(MIN_INTERVAL_MS)
  expect(sent).toEqual(["", draft, draft])
})
