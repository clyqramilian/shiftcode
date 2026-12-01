import { expect, test } from "bun:test"
import { formatBytes } from "./format"

test("bytes", () => {
  expect(formatBytes(0)).toBe("0 B")
  expect(formatBytes(1023)).toBe("1023 B")
})

test("binary units", () => {
  expect(formatBytes(1536)).toBe("1.5 KiB")
  expect(formatBytes(1048576)).toBe("1.0 MiB")
})
