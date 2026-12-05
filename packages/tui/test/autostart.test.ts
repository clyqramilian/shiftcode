import { expect, test } from "bun:test"
import path from "node:path"
import * as Autostart from "../src/autostart"

test("starts nothing when no server is enabled", async () => {
  expect(await Autostart.start(undefined)).toEqual([])
  expect(await Autostart.start({ lmstudio: false, moeshift: false })).toEqual([])
})

test("probes the default local ports", () => {
  expect(Autostart.servers.lmstudio.probe).toBe("http://127.0.0.1:1234/v1/models")
  expect(Autostart.servers.moeshift.probe).toBe("http://127.0.0.1:8080/v1/models")
})

test("logs each server under the state directory", () => {
  expect(path.basename(Autostart.logPath("moeshift"))).toBe("moeshift.log")
})

test("offers MoEShift everywhere but Windows", () => {
  expect(Autostart.available("moeshift", "darwin")).toBe(true)
  expect(Autostart.available("moeshift", "linux")).toBe(true)
  expect(Autostart.available("moeshift", "win32")).toBe(false)
  expect(Autostart.available("lmstudio", "win32")).toBe(true)
})
