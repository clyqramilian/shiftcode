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
