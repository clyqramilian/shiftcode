#!/usr/bin/env node
// Measures how many prompt tokens an OpenAI-compatible server with llama.cpp `timings` reads again at each kind of
// boundary shiftcode produces, from the server's own numbers in the last stream chunk: `timings.prompt_n` (tokens
// read), `timings.cache_n` (tokens reused), `timings.prompt_ms` and `usage.prompt_tokens`.
//
//   node cache-probe.mjs [baseURL=http://127.0.0.1:8080/v1] [model]
//
// The model defaults to the first one from /v1/models. Each request asks for a few output tokens only, so a run takes a
// few minutes at 30-200 prompt tokens/s. Each case is measured against the request just before it, which is the one
// whose cached state the server holds.
import http from "node:http"
import https from "node:https"

const baseURL = (process.argv[2] ?? "http://127.0.0.1:8080/v1").replace(/\/$/, "")
const OUTPUT_TOKENS = 48

// A system prompt of a few thousand characters, like shiftcode's.
const SYSTEM = [
  "You are a coding agent running in a terminal. Help the user inspect files, run commands, edit code and explain results.",
  "",
  "# Working",
  ...Array.from(
    { length: 14 },
    (_, i) =>
      `- Rule ${i + 1}: read the files a change touches before editing them, keep edits small and focused, and run the project's own tests or checks after changing code. Report what changed and what you verified, plainly.`,
  ),
  "",
  "# Tools",
  "Use read to read files, edit to change part of a file, write to create one, shell to run commands and grep to search.",
  "Prefer grep over shell for searching. Never guess file contents; read them.",
  "",
  "# Environment",
  "Working directory: /Users/dev/project",
  "Platform: darwin",
  "Is a git repository: yes",
  `Today's date: ${new Date().toDateString()}`,
].join("\n")

const tool = (name, description, properties, required) => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required, additionalProperties: false } },
})
const str = (description) => ({ type: "string", description })
const TOOLS = [
  tool(
    "read",
    "Read a text file. Returns numbered lines. Use offset and limit for large files.",
    {
      path: str("Absolute or project-relative path"),
      offset: { type: "integer", description: "First line to read, 1-based" },
      limit: { type: "integer", description: "Number of lines to read" },
    },
    ["path"],
  ),
  tool(
    "edit",
    "Replace an exact string in a file. The old string must occur exactly once.",
    {
      path: str("File to edit"),
      old: str("Exact text to replace"),
      new: str("Replacement text"),
    },
    ["path", "old", "new"],
  ),
  tool(
    "write",
    "Create or overwrite a file with the given content.",
    {
      path: str("File to write"),
      content: str("Full file content"),
    },
    ["path", "content"],
  ),
  tool(
    "shell",
    "Run a shell command in the working directory and return its output and exit code.",
    {
      command: str("The command to run"),
      timeout: { type: "integer", description: "Timeout in seconds" },
    },
    ["command"],
  ),
  tool(
    "grep",
    "Search file contents with a regular expression. Returns matching lines with paths.",
    {
      pattern: str("Regular expression"),
      path: str("Directory or file to search"),
    },
    ["pattern"],
  ),
]

// Padding: a file read early in the conversation, so that "whole conversation" and "last turn" differ clearly.
const FILE = Array.from({ length: 40 }, (_, i) =>
  [
    `def item_${i}_value(line: str) -> float:`,
    `    """Parse the value column of inventory line ${i} and return price times quantity."""`,
    `    name, price, quantity = line.split("\\t")[:3]`,
    `    return float(price) * int(quantity)  # item ${i}`,
    "",
  ].join("\n"),
).join("\n")

const call = (id, name, args) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } })
const BASE = [
  { role: "system", content: SYSTEM },
  { role: "user", content: "Read src/inventory.py and tell me what it does." },
  {
    role: "assistant",
    content: "",
    reasoning_content: "The user wants a summary of src/inventory.py. I should read it first.",
    tool_calls: [call("call_base_1", "read", { path: "src/inventory.py" })],
  },
  { role: "tool", tool_call_id: "call_base_1", content: FILE },
  {
    role: "assistant",
    content: "It parses tab-separated inventory lines and computes each item's value as price times quantity.",
    reasoning_content: "The file defines one parser per item. Summarize briefly.",
  },
]

let requests = 0
const results = []

async function main() {
  const model = process.argv[3] ?? (await firstModel())
  console.log(`cache probe: ${baseURL}, model ${model}, ${OUTPUT_TOKENS} output tokens per request\n`)

  // The first request reads everything; it is the baseline.
  const user1 = {
    role: "user",
    content: "Add a function most_valuable(lines, n) that returns the n most valuable items.",
  }
  let history = [...BASE, user1]
  const first = await send(model, history)
  report("first request (baseline)", first, first.usage.prompt_tokens)

  // A tool-loop step: the assistant's reply and a tool result appended.
  history = [...history, ...toolStep(first.message, "call_probe_1", "tests passed: 12")]
  const step = await send(model, history)
  report("tool-loop step", step, step.usage.prompt_tokens - first.usage.prompt_tokens)

  history = [...history, ...toolStep(step.message, "call_probe_2", "src/inventory.py: 1 match")]
  const step2 = await send(model, history)
  report("tool-loop step, again", step2, step2.usage.prompt_tokens - step.usage.prompt_tokens)

  // A new user message after a turn whose assistant messages carried reasoning.
  history = [
    ...history,
    ...answered(step2.message),
    { role: "user", content: "Thanks. Also handle n larger than the item count." },
  ]
  const user = await send(model, history)
  report("new user message after reasoning", user, user.usage.prompt_tokens - step2.usage.prompt_tokens)

  // A harness notice as a user-role message, the way shiftcode delivers subagent results and system updates.
  history = [
    ...history,
    ...answered(user.message),
    {
      role: "user",
      content: "<system-update>\nSubagent finished: the tests in tests/test_inventory.py pass.\n</system-update>",
    },
  ]
  const notice = await send(model, history)
  report("harness notice (user role)", notice, notice.usage.prompt_tokens - user.usage.prompt_tokens)

  // The same history with reasoning_content left out: one tool-loop step with reasoning, then the next one sent with
  // every assistant message's reasoning removed.
  history = [...history, ...toolStep(notice.message, "call_probe_3", "ok")]
  const primed = await send(model, history)
  history = [...history, ...toolStep(primed.message, "call_probe_4", "ok")]
  const stripped = await send(
    model,
    history.map(({ reasoning_content, ...message }) => message),
  )
  report("reasoning_content left out", stripped, stripped.usage.prompt_tokens - primed.usage.prompt_tokens)

  // Warm-up reuse: the system prompt, tools and a placeholder capped at one output token, then a different
  // conversation that starts with the same system prompt and tools.
  const warmup = await send(
    model,
    [
      { role: "system", content: SYSTEM },
      { role: "user", content: "Hi" },
    ],
    TOOLS,
    1,
  )
  report("warm-up request itself", warmup, warmup.usage.prompt_tokens)
  const opening = [
    { role: "system", content: SYSTEM },
    { role: "user", content: "Read README.md and list the setup steps." },
  ]
  const reused = await send(model, opening)
  report("first request after warm-up", reused, reused.usage.prompt_tokens - warmup.usage.prompt_tokens + 8)

  // A changed tool list: the tools are rendered at the start of the prompt, so this reads everything (calibration).
  const tools = TOOLS.map((item, i) =>
    i === 0 ? { ...item, function: { ...item.function, description: item.function.description + " Changed." } } : item,
  )
  const changed = await send(model, opening, tools)
  report("changed tool list (calibration)", changed, 0)

  console.log(`\n${requests} requests. Prompt reading speed: ${speed()} tokens/s on full reads.`)
}

/** Prints one line: what was read again, of how many, and where that boundary falls. */
function report(name, result, added) {
  const t = result.timings
  const total = result.usage?.prompt_tokens
  if (!t || total === undefined) return console.log(`${name.padEnd(36)} no timings in the response`)
  const read = t.prompt_n
  const verdict =
    read >= total * 0.9
      ? "whole conversation"
      : read <= Math.max(0, added) + 200
        ? "only the new part"
        : `the new part and ${fmt(read - Math.max(0, added))} tokens before it`
  results.push({ name, read, total, ms: t.prompt_ms })
  console.log(
    `${name.padEnd(36)} read ${fmt(read)} of ${fmt(total)} tokens again (reused ${fmt(t.cache_n ?? total - read)}, ` +
      `${(t.prompt_ms / 1000).toFixed(1)} s): ${verdict}`,
  )
}

function speed() {
  const full = results.filter((r) => r.read >= r.total * 0.9 && r.ms > 0)
  if (full.length === 0) return "?"
  return Math.round(full.reduce((sum, r) => sum + r.read, 0) / (full.reduce((sum, r) => sum + r.ms, 0) / 1000))
}

const fmt = (n) => (n ?? 0).toLocaleString("en-US")

/**
 * A tool-loop step: the reply replayed as returned (reasoning, text and tool calls) and a result for each of its tool
 * calls. The short output cap usually ends the reply before a tool call, so one is added when it has none.
 */
function toolStep(message, id, output) {
  const replied = message.tool_calls?.length
    ? message
    : { ...message, tool_calls: [call(id, "shell", { command: "python -m pytest -q" })] }
  return [replied, ...replied.tool_calls.map((c) => ({ role: "tool", tool_call_id: c.id, content: output }))]
}

/** The reply replayed as returned before the next user message, with results for any tool calls it made. */
const answered = (message) => (message.tool_calls?.length ? toolStep(message, "", "ok") : [message])

async function firstModel() {
  const response = await fetch(`${baseURL}/models`)
  const body = await response.json()
  const id = body.data?.[0]?.id
  if (!id) throw new Error(`no model listed at ${baseURL}/models`)
  return id
}

/** Sends one streaming chat request and returns the replayable assistant message and the server's numbers. */
function send(model, messages, tools = TOOLS, maxTokens = OUTPUT_TOKENS) {
  requests++
  // Tool results must answer the previous assistant's tool calls by id.
  const body = JSON.stringify({
    model,
    messages,
    tools,
    stream: true,
    stream_options: { include_usage: true },
    max_completion_tokens: maxTokens,
  })
  const url = new URL(`${baseURL}/chat/completions`)
  // node:http has no response timeout by default; a full prompt read can take minutes.
  const client = url.protocol === "https:" ? https : http
  return new Promise((resolve, reject) => {
    const req = client.request(
      url,
      { method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } },
      (res) => {
        let buffer = ""
        const reply = { reasoning: "", content: "", calls: [] }
        let timings
        let usage
        res.setEncoding("utf8")
        res.on("data", (chunk) => {
          buffer += chunk
          const lines = buffer.split("\n")
          buffer = lines.pop()
          for (const line of lines) {
            if (!line.startsWith("data: ") || line === "data: [DONE]") continue
            const event = JSON.parse(line.slice(6))
            if (event.timings) timings = event.timings
            if (event.usage) usage = event.usage
            const delta = event.choices?.[0]?.delta
            if (!delta) continue
            if (delta.reasoning_content) reply.reasoning += delta.reasoning_content
            if (delta.content) reply.content += delta.content
            for (const part of delta.tool_calls ?? []) {
              const entry = (reply.calls[part.index ?? 0] ??= {
                id: "",
                type: "function",
                function: { name: "", arguments: "" },
              })
              if (part.id) entry.id = part.id
              if (part.function?.name) entry.function.name += part.function.name
              if (part.function?.arguments) entry.function.arguments += part.function.arguments
            }
          }
        })
        res.on("end", () => {
          if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}: ${buffer.slice(0, 500)}`))
          // A call cut off by the output cap has incomplete arguments; it is dropped and replaced by withToolCall.
          const calls = reply.calls.filter((c) => c.id && c.function.name && isJSON(c.function.arguments))
          const message = {
            role: "assistant",
            content: reply.content,
            ...(reply.reasoning ? { reasoning_content: reply.reasoning } : {}),
            ...(calls.length ? { tool_calls: calls } : {}),
          }
          resolve({
            message,
            timings,
            usage: usage ?? { prompt_tokens: timings && timings.prompt_n + (timings.cache_n ?? 0) },
          })
        })
        res.on("error", reject)
      },
    )
    req.on("error", reject)
    req.end(body)
  })
}

function isJSON(text) {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

main().catch((error) => {
  console.error(`cache probe failed: ${error.message}`)
  process.exit(1)
})
