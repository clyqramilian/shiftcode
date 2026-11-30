import { expect, test } from "bun:test"
import * as Autostart from "../src/autostart"
import * as Warmup from "../src/warmup"

test("warms up in release builds unless turned off", () => {
  expect(Warmup.enabled({ channel: "shiftcode", setting: undefined })).toBe(true)
  expect(Warmup.enabled({ channel: "shiftcode", setting: true })).toBe(true)
  expect(Warmup.enabled({ channel: "shiftcode", setting: false })).toBe(false)
  // Dev runs and tests keep opencode's behaviour.
  expect(Warmup.enabled({ channel: "local", setting: undefined })).toBe(false)
  expect(Warmup.enabled({ channel: "local", setting: true })).toBe(false)
})

const started = (probe: string): Autostart.Outcome => ({
  type: "started",
  server: { name: "Test", probe, commands: [], args: [] },
  log: "test.log",
})

test("does not wait for servers that were already running", async () => {
  const running: Autostart.Outcome = {
    type: "running",
    server: { name: "Test", probe: "http://127.0.0.1:9/", commands: [], args: [] },
  }
  expect(await Warmup.serversReady([], 0)).toBe(true)
  expect(await Warmup.serversReady([running], 1_000)).toBe(true)
})

test("waits until a server it started answers", async () => {
  let calls = 0
  // Answers 503 while "loading", as llama.cpp servers do, then 200.
  using server = Bun.serve({ port: 0, fetch: () => new Response(null, { status: ++calls < 2 ? 503 : 200 }) })
  expect(await Warmup.serversReady([started(`http://127.0.0.1:${server.port}/v1/models`)], 10_000)).toBe(true)
  expect(calls).toBe(2)
})

test("gives up on a started server that never answers", async () => {
  expect(await Warmup.serversReady([started("http://127.0.0.1:9/v1/models")], 100)).toBe(false)
})
