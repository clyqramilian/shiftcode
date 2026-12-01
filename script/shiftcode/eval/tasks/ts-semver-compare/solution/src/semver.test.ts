import { expect, test } from "bun:test"
import { formatVersion, parseVersion } from "./semver"

test("parse and format", () => {
  expect(parseVersion("1.2.3")).toMatchObject({ major: 1, minor: 2, patch: 3 })
  expect(formatVersion(parseVersion("10.0.7"))).toBe("10.0.7")
  expect(() => parseVersion("1.2")).toThrow()
})
