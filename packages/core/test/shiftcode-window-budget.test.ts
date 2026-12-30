import { expect, test } from "bun:test"
import { SessionCompaction } from "@opencode/core/session/compaction"
import { ReadToolFileSystem } from "@opencode/core/tool/read-filesystem"

// shiftcode: how the context budget follows the window. Whole sessions are in
// packages/server/test/shiftcode-small-window.test.ts.
const limit = (context: number, input?: number) => ({ context, input, output: 8_192 })
const ceiling = (context: number, buffer?: number | string) =>
  SessionCompaction.calculateCeiling(limit(context), buffer, true)

test("compaction starts later the larger the window is, and keeps room for a reply", () => {
  expect([8_192, 16_384, 32_768, 65_536, 131_072, 262_144].map((window) => ceiling(window))).toEqual([
    6_144, 12_288, 24_576, 49_536, 111_412, 222_823,
  ])
  const windows = Array.from({ length: 4_096 }, (_, index) => (index + 1) * 128)
  windows.forEach((window, index) => {
    const reserve = window - ceiling(window)
    expect(ceiling(window)).toBeGreaterThanOrEqual(index === 0 ? 0 : ceiling(windows[index - 1]))
    expect(reserve).toBeGreaterThanOrEqual(Math.floor(window * 0.15))
    expect(reserve).toBeLessThanOrEqual(Math.ceil(window * 0.25))
  })
})

test("a configured buffer wins, unless it leaves no room", () => {
  expect(ceiling(32_768, 4_000)).toBe(28_768)
  expect(ceiling(32_768, "50%")).toBe(16_384)
  expect(ceiling(32_768, 40_000)).toBe(24_576)
  expect(SessionCompaction.calculateCeiling(limit(262_144, 229_376), undefined, true)).toBe(194_970)
})

test("without ShiftCode the thresholds are upstream's", () => {
  const upstream = (context: number) => SessionCompaction.calculateCeiling(limit(context), undefined)
  expect([31_999, 32_768, 65_536, 262_144].map(upstream)).toEqual([27_200, 16_768, 49_536, 222_823])
})

test("a page of a file takes an eighth of a small window and is unchanged on a large one", () => {
  expect([8_192, 16_384, 32_768, 65_536, 131_072, 0].map(ReadToolFileSystem.pageBytes)).toEqual([
    3_072, 6_144, 12_288, 24_576, 49_152, 51_200,
  ])
})
