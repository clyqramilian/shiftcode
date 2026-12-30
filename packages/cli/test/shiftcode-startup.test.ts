import { expect, test } from "bun:test"
import type { OpenCodeClient } from "@opencode/client"
import { LocalServer } from "@opencode/util/local-server"
import { Effect } from "effect"
import { settleModel, waitForModel } from "../src/services/plugin-startup"

// shiftcode: a server whose local models appear a while after it starts answering.
const model = (id: string) => ({
  providerID: id.split("/")[0],
  id: id.split("/").slice(1).join("/"),
  settings: { baseURL: id.startsWith("cloud/") ? "https://api.example.com/v1" : "http://127.0.0.1:11434/v1" },
  capabilities: { tools: true },
})

function fake(input: { models: (reads: number) => string[]; config?: unknown; agent?: string }) {
  const state = { reads: 0, defaults: 0 }
  const client = {
    plugin: { list: async () => ({ data: [{}] }) },
    config: { get: async () => [{ type: "document", info: { model: input.config } }] },
    agent: {
      list: async () => ({
        data: [{ id: "core", model: input.agent ? model(input.agent) : undefined }, { id: "build" }],
      }),
    },
    model: {
      list: async () => ({ data: input.models(++state.reads).map(model) }),
      // As the server chooses in ShiftCode.
      default: async () => {
        state.defaults++
        return { data: LocalServer.pick(input.models(state.reads + state.defaults).map(model), true) }
      },
    },
  } as unknown as OpenCodeClient
  return { client, state }
}

const settle = (client: OpenCodeClient, options: Omit<Parameters<typeof settleModel>[1], "directory"> = {}) =>
  Effect.runPromise(settleModel(client, { directory: "/project", timeout: "300 millis", ...options }))

test("asks once when the model is already there", async () => {
  const { client, state } = fake({ models: () => ["ollama/qwen"], config: "ollama/qwen" })
  expect(await settle(client)).toBeUndefined()
  expect(state.reads).toBe(1)
})

test("waits for discovery to find the requested model", async () => {
  const { client, state } = fake({ models: (reads) => (reads < 4 ? [] : ["ollama/other", "ollama/qwen"]) })
  await settle(client, { selected: { providerID: "ollama", id: "qwen" } })
  expect(state.reads).toBe(4)
})

test("waits for any model when none is named, and returns nothing when none comes", async () => {
  const found = fake({ models: (reads) => (reads < 3 ? [] : ["ollama/qwen"]) })
  expect(await Effect.runPromise(waitForModel(found.client, "/project"))).toHaveLength(1)
  expect(found.state.reads).toBe(3)
  const none = fake({ models: () => [] })
  expect(await Effect.runPromise(waitForModel(none.client, "/project", undefined, "100 millis"))).toEqual([])
})

test("says so when the configured model is replaced by another", async () => {
  const { client } = fake({
    models: () => ["lmstudio/gemma"],
    config: { providerID: "ollama", model: "qwen3:9b" },
  })
  expect(await settle(client)).toBe(
    "ollama/qwen3:9b, the configured model, is not available. Using lmstudio/gemma instead.",
  )
  expect(await settle(client, { resumed: true })).toBe("ollama/qwen3:9b, the configured model, is not available.")
})

test("an agent's own model comes before the configured one", async () => {
  const { client } = fake({ models: () => ["ollama/qwen"], config: "ollama/qwen", agent: "ollama/typo" })
  expect(await settle(client)).toStartWith("ollama/typo, the core agent's model, is not available.")
  expect(await settle(client, { agent: "build" })).toBeUndefined()
})

test("a mistyped name doesn't take the whole wait once its provider has answered", async () => {
  const { client } = fake({ models: () => ["ollama/qwen"] })
  const started = performance.now()
  await settle(client, { selected: { providerID: "ollama", id: "typo" }, timeout: "20 seconds" })
  expect(performance.now() - started).toBeLessThan(10_000)
})

test("a configured model that is offline doesn't take the whole wait when another one is ready", async () => {
  const { client } = fake({ models: () => ["cloud/gpt", "lmstudio/gemma"], config: "ollama/qwen" })
  const started = performance.now()
  expect(await settle(client, { timeout: "20 seconds" })).toEndWith("Using lmstudio/gemma instead.")
  expect(performance.now() - started).toBeLessThan(10_000)
})

test("a model named for this run, and one only a cloud could replace, get the whole wait", async () => {
  const appears = (reads: number) => (reads < 25 ? ["cloud/gpt"] : ["cloud/gpt", "ollama/qwen"])
  const configured = fake({ models: appears, config: "ollama/qwen" })
  expect(await settle(configured.client, { timeout: "20 seconds" })).toBeUndefined()
  const named = fake({ models: (reads) => [...appears(reads), "lmstudio/gemma"] })
  await settle(named.client, { selected: { providerID: "ollama", id: "qwen" }, timeout: "20 seconds" })
  expect(named.state.reads).toBe(25)
})

test("with no model configured, a cloud provider doesn't end the wait for a local one", async () => {
  const { client, state } = fake({ models: (reads) => (reads < 4 ? ["cloud/gpt"] : ["cloud/gpt", "ollama/qwen"]) })
  await settle(client, { timeout: "20 seconds" })
  expect(state.defaults).toBe(4)
})
