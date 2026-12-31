import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { ConfigEntry, ModelInfo } from "@opencode/client"
import { Product } from "@opencode/util/product"
import { render } from "../src/commands/handlers/doctor"
import { type Check, Inspect } from "../src/commands/handlers/doctor/inspect"
import { isolatedEnv } from "./fixture/environment"

const KEY = "sk-very-secret"
const cleanup: Array<() => unknown> = []
afterEach(async () => {
  for (const run of cleanup.splice(0)) await run()
})

type Reply = Response | ((request: Request) => Response | Promise<Response>)

/** A model server that answers these paths and 404s the rest, as real ones do. */
function serve(routes: Record<string, Reply>) {
  const requests: string[] = []
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      const pathname = new URL(request.url).pathname
      requests.push(pathname)
      const reply = routes[pathname]
      if (!reply) return Response.json({ error: "not found" }, { status: 404 })
      return typeof reply === "function" ? reply(request) : reply.clone()
    },
  })
  cleanup.push(() => server.stop(true))
  return { origin: server.url.origin, baseURL: `${server.url.origin}/v1`, requests }
}

const list = (...models: object[]) => Response.json({ object: "list", data: models })
const llamacpp = (id: string, context: number) => ({
  id,
  owned_by: "llamacpp",
  meta: { n_ctx: context, n_ctx_train: 262_144 },
})

/** An address nothing listens on. */
async function closed() {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() })
  const origin = server.url.origin
  await server.stop(true)
  return `${origin}/v1`
}

async function project() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "doctor-")))
  cleanup.push(() => fs.rm(root, { recursive: true, force: true }))
  await fs.mkdir(path.join(root, "work", ".git"), { recursive: true })
  return { root, work: path.join(root, "work"), file: path.join(root, `${Product.config}.json`) }
}

type Setup = {
  readonly baseURL: string
  readonly selected?: string
  readonly context?: number
  readonly input?: number
  readonly key?: string
  readonly known?: readonly Inspect.Known[]
  readonly connected?: string
  readonly tools?: boolean
  readonly speed?: boolean
  readonly instructions?: string
  readonly timeout?: number
  /** What the catalog says the model adds to each request. */
  readonly extra?: Partial<ModelInfo>
  readonly agent?: Inspect.Input["agent"]
}

/** Runs the checks for one configured provider, `box`, with one model, `qwen3-coder`. */
async function doctor(setup: Setup) {
  const { root, work, file } = await project()
  const limit = setup.context ? { context: setup.context, ...(setup.input ? { input: setup.input } : {}) } : undefined
  const selected = setup.selected ?? "box/qwen3-coder"
  await Bun.write(
    file,
    JSON.stringify({
      model: selected,
      provider: {
        box: { options: { baseURL: setup.baseURL, apiKey: setup.key }, models: { "qwen3-coder": { limit } } },
      },
    }),
  )
  if (setup.instructions) await Bun.write(path.join(work, "AGENTS.md"), setup.instructions)
  const settings = { baseURL: setup.baseURL, ...(setup.key ? { apiKey: setup.key } : {}) }
  const entries: ConfigEntry[] = [
    {
      type: "document",
      path: file,
      info: { model: selected, providers: { box: { settings, models: { "qwen3-coder": { limit } } } } },
    },
    { type: "directory", path: root },
  ]
  const checks = await Inspect.run({
    entries,
    models: [
      { ...model("box", "qwen3-coder", settings, { context: 200_000, output: 32_000, ...limit }), ...setup.extra },
    ],
    agent: setup.agent,
    connected: new Set(setup.connected ? [setup.connected] : []),
    directory: work,
    home: root,
    config: root,
    known: setup.known ?? [],
    timeout: setup.timeout,
    tools: setup.tools ?? false,
    speed: setup.speed ?? false,
  })
  return { checks, file, text: render(checks) }
}

function model(
  providerID: string,
  id: string,
  settings: Record<string, unknown>,
  limit: ModelInfo["limit"] = { context: 200_000, output: 32_000 },
): ModelInfo {
  return {
    id,
    modelID: id,
    providerID,
    name: id,
    settings,
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    variants: [],
    time: { released: 0 },
    cost: [],
    status: "active",
    enabled: true,
    limit,
  }
}

const only = (checks: readonly Check[], name: Check["check"]) => {
  const found = checks.filter((item) => item.check === name)
  expect(found).toHaveLength(1)
  return found[0]!
}

describe("model server", () => {
  test("a correct setup passes every check", async () => {
    const server = serve({ "/v1/models": list(llamacpp("qwen3-coder", 65_536)) })
    const { checks, text, file } = await doctor({ baseURL: server.baseURL, context: 65_536 })
    expect(text).toBe(
      [
        `ok    config   ${file}`,
        "ok    model    box/qwen3-coder",
        `ok    server   box  ${server.baseURL}  1 model`,
        "ok    context  box/qwen3-coder  65,536 tokens served",
        "",
        "Everything checked is fine.",
      ].join(os.EOL),
    )
    expect(checks.every((item) => item.status === "ok")).toBe(true)
    // Metadata only.
    expect(server.requests).toEqual(["/v1/models"])
  })

  test("refused", async () => {
    const baseURL = await closed()
    const { checks, file } = await doctor({ baseURL })
    const failed = checks.find((item) => item.check === "server")!
    expect(failed.status).toBe("fail")
    expect(failed.message).toContain(`refused the connection: nothing listens on port ${new URL(baseURL).port}`)
    expect(failed.fixes).toContainEqual({ file, key: "provider.box.options.baseURL", hint: "to the server's address" })
  })

  test("an unresolved host", async () => {
    const { checks } = await doctor({ baseURL: "http://no-such-host-for-doctor:8080/v1", timeout: 20_000 })
    expect(checks.find((item) => item.check === "server")!.message).toContain(
      "the host name no-such-host-for-doctor can't be found",
    )
  })

  test("a server that never answers", async () => {
    const release = Promise.withResolvers<Response>()
    cleanup.push(() => release.resolve(new Response()))
    const server = serve({ "/v1/models": () => release.promise })
    const { checks } = await doctor({ baseURL: server.baseURL, timeout: 100 })
    expect(checks.find((item) => item.check === "server")!.message).toContain("didn't answer in 0.1 seconds")
  })

  test("401 without a key, with a wrong key, and with one only the ShiftCode server knows", async () => {
    const server = serve({
      "/v1/models": (request) =>
        Response.json({ error: `bad key ${request.headers.get("authorization")}` }, { status: 401 }),
    })
    const none = await doctor({ baseURL: server.baseURL })
    expect(only(none.checks, "server")).toMatchObject({
      status: "fail",
      message: expect.stringContaining("needs an API key"),
      fixes: [{ file: none.file, key: "provider.box.options.apiKey", value: "{env:YOUR_KEY_VARIABLE}" }],
    })
    const wrong = await doctor({ baseURL: server.baseURL, key: KEY })
    expect(only(wrong.checks, "server").message).toContain("rejected the configured key")
    expect(JSON.stringify(wrong.checks) + wrong.text).not.toContain(KEY)
    const saved = await doctor({ baseURL: server.baseURL, connected: "box" })
    expect(only(saved.checks, "server").status).toBe("warn")
  })

  test("sends the configured key", async () => {
    const server = serve({
      "/v1/models": (request) =>
        request.headers.get("authorization") === `Bearer ${KEY}`
          ? list(llamacpp("qwen3-coder", 65_536))
          : new Response(null, { status: 401 }),
    })
    const { checks } = await doctor({ baseURL: server.baseURL, key: KEY, context: 65_536 })
    expect(only(checks, "server").status).toBe("ok")
  })

  test("503 while the model loads is a warning, and any other 503 a failure", async () => {
    const loading = serve({
      "/v1/models": Response.json({ error: { message: "Loading model", code: 503 } }, { status: 503 }),
    })
    expect(only((await doctor({ baseURL: loading.baseURL })).checks, "server").status).toBe("warn")
    const down = serve({ "/v1/models": new Response("maintenance", { status: 503 }) })
    expect(only((await doctor({ baseURL: down.baseURL })).checks, "server").status).toBe("fail")
  })

  test("finds a missing /v1, and still checks the model there", async () => {
    const server = serve({ "/v1/models": list(llamacpp("qwen3-coder", 65_536)) })
    const { checks, file } = await doctor({ baseURL: server.origin, context: 65_536 })
    expect(only(checks, "server")).toMatchObject({
      status: "fail",
      fixes: [{ file, key: "provider.box.options.baseURL", value: server.baseURL }],
    })
    expect(only(checks, "context").status).toBe("ok")
  })

  test("finds a missing /v1 when the server answers 200 with an error, as LM Studio does", async () => {
    const server = serve({
      "/models": Response.json({ error: "Unexpected endpoint or method. (GET /models)" }),
      "/v1/models": list({ id: "qwen3-coder" }),
    })
    const { checks } = await doctor({ baseURL: server.origin })
    expect(only(checks, "server").fixes?.[0]?.value).toBe(server.baseURL)
  })

  test("another program on the port", async () => {
    const server = serve({ "/v1/models": new Response("<html></html>") })
    expect(only((await doctor({ baseURL: server.baseURL })).checks, "server").message).toContain("no model list")
  })

  test("does not follow a redirect", async () => {
    const other = serve({ "/v1/models": list({ id: "qwen3-coder" }) })
    const server = serve({ "/v1/models": Response.redirect(`${other.baseURL}/models`, 302) })
    const { checks } = await doctor({ baseURL: server.baseURL })
    expect(only(checks, "server").message).toContain("HTTP 302")
    expect(other.requests).toEqual([])
  })

  test("a login in the address is sent as written, with characters that aren't percent-encoding", async () => {
    const seen: (string | null)[] = []
    const server = serve({
      "/v1/models": (request) => {
        seen.push(request.headers.get("authorization"))
        return new Response(null, { status: 401 })
      },
    })
    for (const [written, password] of [
      ["50%off", "50%off"],
      ["100€uro", "100€uro"],
      ["p%40ss%word", "p@ss%word"],
    ] as const) {
      const { text, checks } = await doctor({ baseURL: server.baseURL.replace("//", `//me:${written}@`) })
      expect(seen.at(-1)).toBe(`Basic ${Buffer.from(`me:${password}`).toString("base64")}`)
      for (const secret of [written, password]) expect(text + JSON.stringify(checks)).not.toContain(secret)
    }
  })

  test("an address without a scheme fails and says what to write", async () => {
    for (const [written, value] of [
      ["localhost:8080/v1", "http://localhost:8080/v1"],
      ["127.0.0.1:18080/v1", "http://127.0.0.1:18080/v1"],
      ["api.example.com/v1", "https://api.example.com/v1"],
    ] as const) {
      const { checks, file } = await doctor({ baseURL: written })
      expect(only(checks, "server"), written).toMatchObject({
        status: "fail",
        message: expect.stringContaining("must start with http://"),
        fixes: [{ file, key: "provider.box.options.baseURL", value }],
      })
      expect(only(checks, "model").message).toBe("box/qwen3-coder")
    }
    // A login or a key in it is not repeated.
    for (const written of [`me:${KEY}@localhost:8080/v1`, `127.0.0.1:8080/v1?key=${KEY}`, "http://", "ftp://box/v1"]) {
      const { checks, text } = await doctor({ baseURL: written })
      expect(only(checks, "server").status, written).toBe("fail")
      expect(only(checks, "server").fixes?.[0]?.value).toBeUndefined()
      expect(text).not.toContain(KEY)
    }
  })

  test("a cloud model without an address gets the same verdict with and without a local server", async () => {
    const running = serve({ "/v1/models": list(llamacpp("m", 65_536)) })
    for (const origin of [running.origin, new URL(await closed()).origin]) {
      const { checks } = await doctor({
        baseURL: "https://api.example.com/v1",
        extra: { settings: {}, package: "@ai-sdk/anthropic" },
        known: [{ name: "llama.cpp", origin, start: "llama-server" }],
      })
      expect(only(checks, "model").message).toContain("not on a local server")
      expect(only(checks, "server").status).toBe("warn")
    }
  })

  test("a server that isn't local is never contacted, and its model is left alone", async () => {
    const { checks } = await doctor({ baseURL: "https://api.example.com/v1" })
    expect(only(checks, "model").message).toContain("not on a local server")
    expect(only(checks, "server")).toMatchObject({
      status: "warn",
      message: expect.stringContaining("no model server is running"),
    })
  })

  test("nothing running names what was looked for and how to start it", async () => {
    const origin = new URL(await closed()).origin
    const { checks, text } = await doctor({
      baseURL: await closed(),
      known: [{ name: "Ollama", providerID: "ollama", origin, start: "ollama serve" }],
    })
    expect(checks.at(-1)!.status).toBe("fail")
    expect(text).toContain(`looked for Ollama (${new URL(origin).port}) and the configured ones`)
    expect(text).toContain("start Ollama: ollama serve")
  })
})

describe("model ID", () => {
  test("suggests the closest served model", async () => {
    const server = serve({ "/v1/models": list({ id: "gemma-3" }, { id: "Qwen/Qwen3-Coder-30B" }) })
    const { checks, file } = await doctor({ baseURL: server.baseURL })
    expect(checks.filter((item) => item.check === "model")[1]).toEqual({
      check: "model",
      status: "fail",
      message: "box/qwen3-coder is not on the server, which has gemma-3, Qwen/Qwen3-Coder-30B",
      fixes: [{ file, key: "provider.box.models.qwen3-coder.id", value: "Qwen/Qwen3-Coder-30B" }],
    })
  })

  test("is only a warning on llama.cpp with one model, which ignores the ID", async () => {
    const server = serve({ "/v1/models": list(llamacpp("other.gguf", 65_536)) })
    const { checks } = await doctor({ baseURL: server.baseURL, context: 65_536 })
    expect(checks.filter((item) => item.check === "model")[1]!.status).toBe("warn")
    expect(only(checks, "context").status).toBe("ok")
  })

  test("a selected model that doesn't exist", async () => {
    const server = serve({ "/v1/models": list(llamacpp("qwen3-coder", 65_536)) })
    const { checks, file } = await doctor({ baseURL: server.baseURL, selected: "box/qwen3-codr", context: 65_536 })
    expect(only(checks, "model")).toMatchObject({
      status: "fail",
      message: "box/qwen3-codr doesn't exist; box has qwen3-coder",
      fixes: [{ file, key: "model", value: "box/qwen3-coder" }],
    })
  })

  test("the default agent's own model comes before the configured one", async () => {
    const server = serve({ "/v1/models": list(llamacpp("qwen3-coder", 65_536)) })
    const { checks, file } = await doctor({
      baseURL: server.baseURL,
      context: 65_536,
      agent: { id: "core", model: { providerID: "box", id: "qwen3-codr" } },
    })
    expect(only(checks, "model")).toMatchObject({
      status: "fail",
      message: "box/qwen3-codr, the core agent's model, doesn't exist; box has qwen3-coder",
      fixes: [{ file, key: "agents.core.model", value: "box/qwen3-coder" }],
    })
  })

  test("closest", () => {
    expect(Inspect.closest("QWEN3-coder", ["a", "org/qwen3-coder.gguf"])).toBe("org/qwen3-coder.gguf")
    expect(Inspect.closest("llama", ["mistral-nemo", "gemma"])).toBeUndefined()
  })
})

describe("context", () => {
  test("too high in the config", async () => {
    const server = serve({ "/v1/models": list(llamacpp("qwen3-coder", 32_768)) })
    const { checks, file, text } = await doctor({ baseURL: server.baseURL, context: 262_144, input: 229_376 })
    expect(only(checks, "context")).toEqual({
      check: "context",
      status: "fail",
      message: "box/qwen3-coder  the server serves 32,768 tokens, but ShiftCode assumes 262,144 tokens".replace(
        "ShiftCode",
        Product.title,
      ),
      fixes: [
        { file, key: "provider.box.models.qwen3-coder.limit.context", value: 32_768 },
        { file, key: "provider.box.models.qwen3-coder.limit.input", remove: true },
      ],
    })
    expect(text).toContain(`set provider.box.models.qwen3-coder.limit.context to 32768 in ${file}`)
  })

  test("small, and too small for the project's instructions", async () => {
    const server = serve({ "/v1/models": list(llamacpp("qwen3-coder", 8_192)) })
    const small = await doctor({ baseURL: server.baseURL, context: 8_192 })
    expect(only(small.checks, "context")).toMatchObject({
      status: "warn",
      message: expect.stringContaining("8,192 tokens is small for an agent: Core's prompt takes about 2,200 tokens"),
      fixes: [{ hint: expect.stringContaining("--ctx-size") }],
    })
    const full = await doctor({ baseURL: server.baseURL, context: 8_192, instructions: "x".repeat(40_000) })
    expect(only(full.checks, "context").message).toContain("can't hold a request")
    expect(only(full.checks, "context").message).toContain("instructions about 10,000 tokens")
  })

  test("not reported is said, not guessed", async () => {
    const server = serve({ "/v1/models": list({ id: "qwen3-coder", meta: { n_ctx_train: 262_144 } }) })
    const set = only((await doctor({ baseURL: server.baseURL, context: 32_768 })).checks, "context")
    expect(set).toMatchObject({ status: "ok", message: expect.stringContaining("not reported") })
    const unset = only((await doctor({ baseURL: server.baseURL })).checks, "context")
    expect(unset).toMatchObject({ status: "warn", message: expect.stringContaining("assumes 200,000 tokens") })
    expect(unset.fixes![0]!.value).toBeUndefined()
  })

  test("Ollama: the running model's context, else its num_ctx, else unknown", async () => {
    const ollama = (running: object[], parameters: string) =>
      serve({
        "/v1/models": list({ id: "qwen3-coder:latest", owned_by: "library" }),
        "/api/ps": Response.json({ models: running }),
        "/api/show": async (request) =>
          Response.json(
            (await request.json()).model === "qwen3-coder"
              ? { parameters, capabilities: ["completion"], model_info: { "qwen3.context_length": 262_144 } }
              : {},
          ),
      })
    const running = await doctor({
      baseURL: ollama([{ model: "qwen3-coder:latest", context_length: 4_096 }], "num_ctx 32768").baseURL,
      context: 32_768,
    })
    expect(running.checks.find((item) => item.check === "context")!.message).toContain("serves 4,096 tokens")
    // `capabilities` without `tools`.
    expect(only(running.checks, "tools").status).toBe("warn")
    const idle = await doctor({
      baseURL: ollama([], "stop x\nnum_ctx                        32768").baseURL,
      context: 262_144,
    })
    expect(only(idle.checks, "context").fixes![0]!.value).toBe(32_768)
    const unknown = await doctor({ baseURL: ollama([], "").baseURL, context: 32_768 })
    expect(only(unknown.checks, "context").message).toContain("not reported while the model isn't loaded")
  })

  test("LM Studio: the smallest loaded instance", async () => {
    const server = serve({
      "/v1/models": list({ id: "qwen3-coder" }),
      "/api/v1/models": Response.json({
        models: [
          {
            key: "qwen3-coder",
            max_context_length: 262_144,
            loaded_instances: [{ config: { context_length: 32_768 } }, { config: { context_length: 20_000 } }],
          },
        ],
      }),
    })
    const { checks } = await doctor({ baseURL: server.baseURL, context: 262_144 })
    expect(only(checks, "context").fixes![0]!.value).toBe(20_000)
  })

  test("without a limit in the config the server's own counts", async () => {
    const server = serve({ "/v1/models": list(llamacpp("qwen3-coder", 65_536)) })
    const { checks } = await doctor({ baseURL: server.baseURL })
    expect(only(checks, "context")).toEqual({
      check: "context",
      status: "ok",
      message: "box/qwen3-coder  65,536 tokens served",
    })
  })
})

/** A streamed answer, with the chunks a server would send. */
const stream = (...chunks: object[]) =>
  new Response([...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}`), "data: [DONE]", ""].join("\n\n"), {
    headers: { "content-type": "text/event-stream" },
  })
const delta = (value: object, finish?: string) => ({
  choices: [{ index: 0, delta: value, finish_reason: finish ?? null }],
})

describe("--tools", () => {
  const ask = async (reply: Reply, key?: string, extra?: Partial<ModelInfo>) => {
    const server = serve({ "/v1/models": list(llamacpp("qwen3-coder", 65_536)), "/v1/chat/completions": reply })
    const result = await doctor({ baseURL: server.baseURL, context: 65_536, tools: true, key, extra })
    expect(server.requests.filter((item) => item === "/v1/chat/completions")).toHaveLength(1)
    return only(result.checks, "tools")
  }

  test("passes on a structured call, streamed in parts", async () => {
    const call = (value: object) => delta({ tool_calls: [{ index: 0, ...value }] })
    const result = await ask(
      stream(
        delta({ reasoning_content: "I should call report_status(status)." }),
        call({ id: "1", function: { name: "report_status", arguments: "" } }),
        call({ function: { arguments: '{"status":' } }),
        call({ function: { arguments: '"ready"}' } }),
        delta({}, "tool_calls"),
      ),
    )
    expect(result.status).toBe("ok")
  })

  test("tells a call written as text from no call", async () => {
    const written = await ask(
      stream(delta({ content: '<tool_call>{"name": "report_status", "arguments": {"status": "ready"}}</tool_call>' })),
    )
    expect(written).toMatchObject({ status: "fail", message: expect.stringContaining("came back as text") })
    const none = await ask(stream(delta({ content: "The status is ready." }, "stop")))
    expect(none).toMatchObject({ status: "fail", message: expect.stringContaining("without calling") })
  })

  test("broken arguments and an answer that ran out", async () => {
    const broken = await ask(
      stream(delta({ tool_calls: [{ index: 0, function: { name: "report_status", arguments: '{"status": ' } }] })),
    )
    expect(broken.message).toContain("arguments don't fit")
    expect((await ask(stream(delta({ reasoning_content: "Hmm" }, "length")))).message).toContain(
      "used its whole answer",
    )
  })

  test("ignores an empty error in a chunk", async () => {
    const call = { tool_calls: [{ index: 0, function: { name: "report_status", arguments: '{"status":"ready"}' } }] }
    expect((await ask(stream({ ...delta(call), error: null }))).status).toBe("ok")
  })

  test("never repeats a key from a header or the body, in full or in part", async () => {
    const headers = { Authorization: "Token header-secret-1234567", "x-tenant": "ab12" }
    const extra = { headers, body: { extra_body: { api_key: "body-secret-7654321" } } }
    const say = (message: string, status: number) =>
      ask(Response.json({ error: { message } }, { status }), undefined, extra)
    const echo =
      "no access for header-secret-1234567 (header-secr...4567), tenant=ab12, body-secret-7654321 or 'HEADER-SECRET-1234567'"
    expect((await say(echo, 401)).message).toEndWith("HTTP 401: the server wants a key it accepts")
    expect((await say(echo, 400)).message).toEndWith("HTTP 400: no access for *** (***), tenant=***, *** or '***'")
  })

  test("passes on the server's reason without the key it repeats", async () => {
    const result = await ask(
      Response.json({ error: { message: `tools param requires --jinja flag (${KEY})` } }, { status: 500 }),
      KEY,
    )
    expect(result.message).toContain("HTTP 500: tools param requires --jinja flag (***)")
  })
})

describe("--speed", () => {
  test("reports llama.cpp's timings for the same prefix", async () => {
    const bodies: Array<{ messages: Array<{ content: string }> }> = []
    const server = serve({
      "/v1/models": list(llamacpp("qwen3-coder", 65_536)),
      "/v1/chat/completions": async (request) => {
        bodies.push(await request.json())
        const timings =
          bodies.length === 1
            ? { cache_n: 0, prompt_n: 1_000, prompt_ms: 2_000, predicted_n: 10, predicted_ms: 500 }
            : { cache_n: 990, prompt_n: 10, prompt_ms: 50, predicted_n: 40, predicted_ms: 1_000 }
        return stream(delta({ content: "36" }), { choices: [], usage: { prompt_tokens: 1_000 }, timings })
      },
    })
    const { checks } = await doctor({ baseURL: server.baseURL, context: 65_536, speed: true })
    const speed = only(checks, "speed")
    expect(speed.status).toBe("ok")
    expect(speed.message).toBe(
      "box/qwen3-coder  99% of a repeated prompt from the cache (990 tokens of 1,000 tokens); reads 500 tokens/s; writes 40 tokens/s",
    )
    expect(bodies[0]!.messages[0]).toEqual(bodies[1]!.messages[0]!)
    expect(bodies[0]!.messages[1]).not.toEqual(bodies[1]!.messages[1]!)
  })

  test("without timings gives the measured time to the first token and no speeds", async () => {
    const server = serve({
      "/v1/models": list(llamacpp("qwen3-coder", 65_536)),
      "/v1/chat/completions": () => stream(delta({ role: "assistant", content: "" }), delta({ content: "36" })),
    })
    const speed = only((await doctor({ baseURL: server.baseURL, context: 65_536, speed: true })).checks, "speed")
    expect(speed.message).toMatch(/cache reuse not reported; first token after \d+\.\d s, then \d+\.\d s/)
    expect(Object.keys(speed.measured!)).toEqual(["firstTokenMs"])
  })

  test("warns when the cache isn't reused", async () => {
    const server = serve({
      "/v1/models": list(llamacpp("qwen3-coder", 65_536)),
      "/v1/chat/completions": () =>
        stream(delta({ content: "36" }), { timings: { cache_n: 0, prompt_n: 1_000, prompt_ms: 1_000 } }),
    })
    expect(only((await doctor({ baseURL: server.baseURL, context: 65_536, speed: true })).checks, "speed").status).toBe(
      "warn",
    )
  })
})

test("finds the setting in whichever file and spelling has it", async () => {
  const { root, work } = await project()
  const server = serve({ "/v1/models": list(llamacpp("org/m:q4", 32_768)) })
  const global = path.join(root, `${Product.config}.json`)
  const local = path.join(work, `${Product.config}.jsonc`)
  const limit = { context: 65_536 }
  await Bun.write(global, JSON.stringify({ provider: { box: { options: { baseURL: server.baseURL } } } }))
  await Bun.write(local, `// mine\n${JSON.stringify({ providers: { box: { models: { "org/m:q4": { limit } } } } })}`)
  const settings = { baseURL: server.baseURL }
  const checks = await Inspect.run({
    entries: [
      { type: "document", path: global, info: { providers: { box: { settings } } } },
      { type: "directory", path: root },
      { type: "document", path: local, info: { providers: { box: { models: { "org/m:q4": { limit } } } } } },
    ],
    models: [model("box", "org/m:q4", settings, { context: 65_536, output: 32_000 })],
    connected: new Set(),
    directory: work,
    home: root,
    config: root,
    known: [],
    tools: false,
    speed: false,
  })
  expect(only(checks, "context").fixes).toEqual([
    { file: local, key: 'providers.box.models["org/m:q4"].limit.context', value: 32_768 },
  ])
})

// The command is only in ShiftCode builds, so these run the CLI with the define that makes one.
describe("command", () => {
  async function run(root: string, args: string[]) {
    const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "../src/index.ts"), "doctor", ...args], {
      cwd: path.join(root, "work"),
      env: isolatedEnv(root, {
        OPENCODE_CONFIG_CONTENT: undefined,
        // Options rather than arguments, so the private server the command starts gets them too. The preload is the one
        // bunfig.toml names, which isn't read from this working directory.
        BUN_OPTIONS: `--preload ${Bun.resolveSync("@opentui/solid/preload", import.meta.dir)} --define SHIFTCODE_APP='"shiftcode-test"'`,
      }),
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    return { stdout, stderr, exitCode }
  }

  test("reports a malformed file the server dropped, and hides the key", async () => {
    const { root, work } = await project()
    const server = serve({ "/v1/models": list(llamacpp("m", 32_768)) })
    const broken = path.join(work, "shiftcode.json")
    await Bun.write(
      path.join(root, "config", "shiftcode.json"),
      JSON.stringify({
        model: "box/m",
        provider: {
          box: {
            npm: "@ai-sdk/openai-compatible",
            options: { baseURL: server.baseURL, apiKey: KEY },
            models: { m: { limit: { context: 32_768, output: 4_096 } } },
          },
        },
      }),
    )
    await Bun.write(broken, '{\n  "model": "box/other"\n  "share": "manual"\n}')
    const result = await run(root, ["--standalone", "--json"])
    expect(result.stderr).toBe("")
    const report: { ok: boolean; checks: Check[] } = JSON.parse(result.stdout)
    expect(report.ok).toBe(false)
    expect(report.checks.find((item) => item.check === "config" && item.status === "fail")!.message).toBe(
      `${broken} is ignored: comma expected at line 3, column 3`,
    )
    expect(report.checks.filter((item) => item.message.includes("box")).map((item) => item.status)).toEqual([
      "ok",
      "ok",
      "ok",
    ])
    expect(result.stdout).not.toContain(KEY)
    expect(result.exitCode).toBe(1)
  }, 60_000)

  test("refuses a remote server without contacting it", async () => {
    const { root } = await project()
    const result = await run(root, ["--server", "http://192.0.2.1:4096"])
    expect(result.stderr).toContain("--server is another one")
    expect(result.exitCode).toBe(1)
  })
})
