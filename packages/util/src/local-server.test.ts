import { expect, test } from "bun:test"
import { LocalServer } from "./local-server.js"

test("tells this machine and its network from the internet", () => {
  for (const url of [
    "http://127.0.0.1:8000/v1",
    "http://localhost:11434/v1",
    "http://[::1]:8080",
    "http://10.0.0.4:1234/v1",
    "http://172.31.0.9/v1",
    "http://192.168.1.20:8000",
    "http://100.70.1.2:18984/v1",
    "http://[fd12:3456::1]:8000",
    "http://studio:8000/v1",
    "http://studio.local:8000/v1",
    "https://box.tail1234.ts.net:8846/v1",
  ])
    expect([url, LocalServer.isLocal(url)]).toEqual([url, true])
  for (const url of [
    "https://api.openai.com/v1",
    "https://opencode.ai/zen/v1",
    "http://172.32.0.1/v1",
    "http://100.128.0.1/v1",
    "http://8.8.8.8",
    "https://localhost.example.com/v1",
    "https://local.example.com",
    "not a url",
    undefined,
  ])
    expect([url, LocalServer.isLocal(url)]).toEqual([url, false])
})

test("ShiftCode never uses a cloud model nobody chose", () => {
  expect(LocalServer.automatic("https://opencode.ai/zen/v1", true)).toBe(false)
  expect(LocalServer.automatic(undefined, true)).toBe(false)
  expect(LocalServer.automatic("http://127.0.0.1:8000/v1", true)).toBe(true)
  // Upstream's behavior, which every build without SHIFTCODE_APP keeps.
  expect(LocalServer.automatic("https://opencode.ai/zen/v1")).toBe(true)
})
