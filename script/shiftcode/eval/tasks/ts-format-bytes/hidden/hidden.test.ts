import { expect, test } from "bun:test"
import { formatBytes } from "./src/format"

test("bytes have no decimals", () => {
  expect(formatBytes(0)).toBe("0 B")
  expect(formatBytes(1)).toBe("1 B")
  expect(formatBytes(1023)).toBe("1023 B")
})

test("binary units", () => {
  expect(formatBytes(1024)).toBe("1.0 KiB")
  expect(formatBytes(1536)).toBe("1.5 KiB")
  expect(formatBytes(1048576)).toBe("1.0 MiB")
  expect(formatBytes(5 * 1024 ** 3)).toBe("5.0 GiB")
  expect(formatBytes(3.25 * 1024 ** 4)).toBe("3.3 TiB")
  expect(formatBytes(2 * 1024 ** 5)).toBe("2.0 PiB")
  expect(formatBytes(1024 ** 6)).toBe("1024.0 PiB")
})

test("rounding up moves to the next unit", () => {
  expect(formatBytes(1048575)).toBe("1.0 MiB")
  expect(formatBytes(1024 * 1024 - 60)).toBe("1023.9 KiB")
})

test("decimals", () => {
  expect(formatBytes(1536, 2)).toBe("1.50 KiB")
  expect(formatBytes(1500, 0)).toBe("1 KiB")
  expect(formatBytes(1023, 2)).toBe("1023 B")
})

test("negative sizes", () => {
  expect(formatBytes(-1536)).toBe("-1.5 KiB")
  expect(formatBytes(-12)).toBe("-12 B")
})
