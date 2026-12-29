import { expect, test } from "bun:test"
import { compareVersions, parseVersion, sortVersions } from "./src/semver"

const ORDERED = [
  "1.0.0-alpha",
  "1.0.0-alpha.1",
  "1.0.0-alpha.beta",
  "1.0.0-beta",
  "1.0.0-beta.2",
  "1.0.0-beta.11",
  "1.0.0-rc.1",
  "1.0.0",
  "1.0.1",
  "1.1.0",
  "1.10.0",
  "2.0.0",
  "10.0.0",
]

test("SemVer precedence", () => {
  for (let i = 0; i < ORDERED.length; i++)
    for (let j = 0; j < ORDERED.length; j++)
      expect([ORDERED[i], ORDERED[j], compareVersions(ORDERED[i]!, ORDERED[j]!)]).toEqual([
        ORDERED[i],
        ORDERED[j],
        Math.sign(i - j),
      ])
})

test("build metadata and leading v", () => {
  expect(compareVersions("1.0.0+build.5", "1.0.0")).toBe(0)
  expect(compareVersions("1.0.0-rc.1+exp.sha.5114f85", "1.0.0-rc.1+other")).toBe(0)
  expect(compareVersions("v1.2.3", "1.2.3")).toBe(0)
  expect(compareVersions("v2.0.0", "v10.0.0")).toBe(-1)
})

test("numeric identifiers sort before alphanumeric ones", () => {
  expect(compareVersions("1.0.0-1", "1.0.0-a")).toBe(-1)
  expect(compareVersions("1.0.0-x.7.z.92", "1.0.0-x.7.z.92")).toBe(0)
  expect(compareVersions("1.0.0-a-b", "1.0.0-a")).toBe(1)
})

test("sortVersions returns a new sorted array", () => {
  const input = ["1.0.0", "1.0.0-rc.1", "0.9.9", "v1.0.0-beta.11", "1.0.0-beta.2"]
  const copy = [...input]
  expect(sortVersions(input)).toEqual(["0.9.9", "1.0.0-beta.2", "v1.0.0-beta.11", "1.0.0-rc.1", "1.0.0"])
  expect(input).toEqual(copy)
  expect(sortVersions([])).toEqual([])
})

test("invalid versions throw", () => {
  for (const bad of ["", "1", "1.2", "1.2.3.4", "01.2.3", "1.02.3", "1.0.0-01", "1.0.0-alpha..1", "1.0.0-", "1.0.0+", "a.b.c", "1.0.0-al$pha"]) {
    expect(() => compareVersions(bad, "1.0.0")).toThrow()
    expect(() => compareVersions("1.0.0", bad)).toThrow()
  }
  expect(() => sortVersions(["1.0.0", "nope"])).toThrow()
})

test("parseVersion keeps working", () => {
  expect(parseVersion("1.2.3")).toMatchObject({ major: 1, minor: 2, patch: 3 })
})
