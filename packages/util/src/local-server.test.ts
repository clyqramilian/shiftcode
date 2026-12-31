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
    "localhost:8080/v1",
    "file://localhost/v1",
    "not a url",
    undefined,
  ])
    expect([url, LocalServer.isLocal(url)]).toEqual([url, false])
})

test("ShiftCode never uses a cloud model nobody chose", () => {
  const cloud = { settings: { baseURL: "https://opencode.ai/zen/v1" } }
  const local = { settings: { baseURL: "http://127.0.0.1:8000/v1" } }
  expect(LocalServer.automatic(cloud, true)).toBe(false)
  expect(LocalServer.automatic({}, true)).toBe(false)
  expect(LocalServer.automatic(local, true)).toBe(true)
  // Ollama's `gpt-oss:120b-cloud`, which it lists like any other model.
  expect(LocalServer.automatic({ ...local, canonical: "cloud" }, true)).toBe(false)
  // Upstream's behavior, which every build without SHIFTCODE_APP keeps.
  expect(LocalServer.automatic(cloud)).toBe(true)
})

test("prefers a local model with tools when nobody chose one", () => {
  const model = (id: string, baseURL: string, tools: boolean) => ({
    id,
    settings: { baseURL },
    capabilities: { tools },
  })
  const cloud = model("cloud", "https://opencode.ai/zen/v1", true)
  const deem = model("deem-4b", "http://127.0.0.1:11434/v1", false)
  const qwen = model("qwen", "http://127.0.0.1:11434/v1", true)
  expect(LocalServer.pick([cloud, deem, qwen], true)?.id).toBe("qwen")
  // vLLM never reports tools, so a model without them is still better than none.
  expect(LocalServer.pick([cloud, deem], true)?.id).toBe("deem-4b")
  expect(LocalServer.pick([cloud], true)).toBeUndefined()
  const remote = { ...qwen, id: "gpt-oss:120b-cloud", canonical: "cloud" }
  expect(LocalServer.pick([remote, qwen], true)?.id).toBe("qwen")
  expect(LocalServer.pick([remote, deem], true)?.id).toBe("deem-4b")
  expect(LocalServer.pick([remote], true)).toBeUndefined()
  // Upstream's behavior.
  expect(LocalServer.pick([deem, qwen])?.id).toBe("deem-4b")
})

test("names the models a mistyped one could have been", () => {
  const hint = (id: string, listed?: string[], providerID = "local") =>
    LocalServer.unavailableHint({ providerID, id }, listed)
  expect(hint("qwen3:8", ["gemma", "qwen3:8b"])).toBe("local has qwen3:8b, gemma.")
  expect(hint("m9", ["a", "b", "c", "d", "e", "f", "m8"])).toBe("local has m8, a, b, c, d and 2 more.")
  expect(hint("x", [])).toContain("local lists no models.")
  expect(hint("x", undefined, "ollama")).toContain("Ollama isn't running or has no models.")
  expect(hint("claude", undefined, "anthropic")).toBeUndefined()
})
