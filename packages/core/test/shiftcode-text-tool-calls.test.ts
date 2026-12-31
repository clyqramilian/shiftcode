import { describe, expect, test } from "bun:test"
import { ToolDefinition } from "@opencode/ai/effect"
import { App } from "@opencode/core/app"
import { Model } from "@opencode/core/model"
import { ModelResolver } from "@opencode/core/model-resolver"
import { ShiftCodePlugin } from "@opencode/core/plugin/shiftcode"
import { Provider } from "@opencode/core/provider"
import { TextToolCall } from "@opencode/core/session/text-tool-call"
import type { ProviderEditor, ProviderRecord } from "@opencode/plugin/effect/provider"
import { Effect } from "effect"
import { it } from "./lib/effect"
import { host } from "./plugin/host"

// shiftcode: the flag reaches the model only for local OpenAI-compatible servers.
const resolve = Effect.fnUntraced(function* (settings: Record<string, unknown>, channel = "shiftcode") {
  const provider: Provider.Info = {
    ...Provider.Info.empty(Provider.ID.make("p")),
    package: "@opencode/ai/providers/openai-compatible",
    compatibility: { requireFinishReason: false },
    settings,
  }
  const record: ProviderRecord = { provider, models: new Map() }
  const draft = structuredClone(provider)
  const editor = {
    list: () => [record],
    update: (_id: string, update: (value: never) => void) => update(draft as never),
  } as unknown as ProviderEditor
  const base = host()
  yield* ShiftCodePlugin.LocalServers.effect(
    host({
      provider: {
        ...base.provider,
        transform: (callback) => (callback(editor), Effect.succeed({ dispose: Effect.void })),
      },
    }),
  ).pipe(Effect.provideService(App.Service, App.make({ channel }))) as Effect.Effect<void>
  const model = yield* ModelResolver.fromCatalogModel({
    ...Model.Info.default(draft.id, Model.ID.make("m")),
    package: draft.package,
    compatibility: draft.compatibility,
    settings: draft.settings,
    body: draft.body,
  })
  return { settings: draft.settings, compatibility: model.compatibility }
})

describe("unparsed output", () => {
  it.effect("is expected from local servers, beside the configured compatibility", () =>
    Effect.gen(function* () {
      const local = yield* resolve({ baseURL: "http://127.0.0.1:8000/v1", apiKey: "x" })
      expect(local.compatibility).toMatchObject({ unparsedOutput: true, requireFinishReason: false })
    }),
  )

  it.effect("is not expected from cloud providers or outside ShiftCode", () =>
    Effect.gen(function* () {
      const cloud = yield* resolve({ baseURL: "https://api.example.com/v1", apiKey: "x" })
      const upstream = yield* resolve({ baseURL: "http://127.0.0.1:8000/v1", apiKey: "x" }, "latest")
      for (const model of [cloud, upstream]) expect(model.compatibility?.unparsedOutput).toBeUndefined()
    }),
  )
})

describe("a tool call written as text", () => {
  const tools = ["shell", "status"].map((name) => ToolDefinition.make({ name, description: "", inputSchema: {} }))
  const json = '{"name":"shell","arguments":{"command":"ls"}}'
  const hermes = `<tool_call>\n${json}\n</tool_call>`
  const qwen = "<function=shell>\n<parameter=command>\nls\n</parameter>\n</function>"

  test.each([
    ["Hermes", `notes.md says:\n\n${hermes}\n`],
    ["several", `${hermes}\n<tool_call>{"name":"status","arguments":{}}</tool_call>`],
    ["Qwen in the wrapper", `<tool_call>\n${qwen}\n</tool_call>`],
    ["Qwen without the wrapper", `Let me look.\n${qwen}`],
    ["Qwen with only the closing tag of the wrapper", `${qwen}\n</tool_call>`],
    ["Mistral's list", `[TOOL_CALLS] [${json}]`],
    ["Mistral's named form", '[TOOL_CALLS]shell[CALL_ID]a1B2c3D4e[ARGS]{"command": "ls"}'],
    ["Mistral's older named form", '[TOOL_CALLS]shell{"command":"ls"}'],
    ["bare JSON", json],
    ["Llama's bare JSON", '{"name": "shell", "parameters": {"command": "ls"}}'],
  ])("is noticed: %s", (_, text) => {
    expect(TextToolCall.ends(text, tools)).toBe(true)
    expect(TextToolCall.ends(text, [])).toBe(false)
  })

  test.each([
    ["an ordinary answer", "Done. The tests pass."],
    ["nothing", ""],
    ["a fenced call", `\`\`\`\n${hermes}\n\`\`\``],
    ["a call mid-answer", `${hermes}\nThat lists the files.`],
    ["an unknown tool", '<tool_call>{"name":"deploy","arguments":{}}</tool_call>'],
    ["an unknown tool in XML", "<function=deploy></function>"],
    ["truncated JSON", '<tool_call>\n{"name":"shell","arguments":{"command":"ls'],
    ["truncated JSON in the wrapper", '<tool_call>{"name":"shell","arguments":{"command":"ls"}</tool_call>'],
    ["truncated XML", "<function=shell>\n<parameter=command>\nls"],
    ["bare JSON after text", `Run this:\n${json}`],
    ["an unrelated JSON answer", '{"name":"shell","version":"1.0.0"}'],
    ["only a closing tag", "</tool_call>"],
    ["only a closing function tag", "</function>"],
  ])("is not seen in %s", (_, text) => {
    expect(TextToolCall.ends(text, tools)).toBe(false)
  })
})
