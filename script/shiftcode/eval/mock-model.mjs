#!/usr/bin/env node
// Scripted OpenAI-compatible server for testing the eval plumbing without a real model.
//
//   node mock-model.mjs [port=8080] [tasksDir=./tasks]
//
// It recognizes an eval task by its prompt, then answers like an agent would: one deliberately wrong
// edit (to exercise edit-miss counting), one write per file in the task's solution/, then a final
// text answer. Responses stream with llama.cpp-style `timings`; prompt tokens are estimated as
// chars/4 and a single cached prompt (like one inference slot) gives `cache_n`. Requests without
// tools (titles, summaries) get a short text answer.
//
// Like llama.cpp it serves /health, GET /slots and POST /slots/0?action=erase. MOCK_CACHE_RAM=1 also
// keeps replaced prompts in a store that an erase leaves alone, like llama.cpp's --cache-ram;
// MOCK_SLOTS=off answers the slot endpoints with 501, like a server that does not allow them.
import http from "node:http"
import fs from "node:fs"
import path from "node:path"

const port = Number(process.argv[2] ?? 8080)
const tasksDir = path.resolve(process.argv[3] ?? path.join(import.meta.dirname, "tasks"))
let slot = ""
const saved = []

const tasks = fs.readdirSync(tasksDir).flatMap((id) => {
  const file = path.join(tasksDir, id, "prompt.md")
  if (!fs.existsSync(file)) return []
  const solution = path.join(tasksDir, id, "solution")
  return [
    { id, prompt: fs.readFileSync(file, "utf8").trim(), files: fs.existsSync(solution) ? listFiles(solution) : [] },
  ]
})

function listFiles(root, dir = root) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return listFiles(root, full)
    return [{ path: path.relative(root, full), content: fs.readFileSync(full, "utf8") }]
  })
}

const text = (content) => (typeof content === "string" ? content : (content ?? []).map((p) => p.text ?? "").join(""))

// Finds a tool by candidate names and maps its parameters by pattern, so the script works with
// shiftcode/opencode (path, oldString) and other harnesses (file_path, old_string, oldText).
function tool(tools, names, params) {
  const t = tools.find((t) => names.includes(t.function?.name))
  if (!t) return
  const props = Object.keys(t.function.parameters?.properties ?? {})
  const mapped = Object.fromEntries(Object.entries(params).map(([k, re]) => [k, props.find((p) => re.test(p))]))
  if (Object.values(mapped).some((v) => !v)) return
  return { name: t.function.name, params: mapped }
}

function plan(req) {
  const tools = req.tools ?? []
  const messages = req.messages ?? []
  const firstUser = text(messages.find((m) => m.role === "user")?.content)
  const task = tools.length ? tasks.find((t) => firstUser.includes(t.prompt.slice(0, 200))) : undefined
  if (!task) return { content: tools.length ? "I don't know this task." : "Eval task" }
  // Code Mode (shiftcode, opencode) puts write and edit behind `execute`, as JavaScript.
  const code = tool(tools, ["execute"], { code: /^code$/ })
  const viaCode = (name, keys) => ({
    name: code.name,
    params: { code: code.params.code },
    wrap: (args) => ({
      code: `return await tools.${name}(${JSON.stringify(Object.fromEntries(Object.entries(args).map(([k, v]) => [keys[k], v])))})`,
    }),
  })
  const write =
    tool(tools, ["write", "Write", "write_file"], { path: /path/i, content: /^content$/i }) ??
    (code && viaCode("write", { path: "path", content: "content" }))
  const edit =
    tool(tools, ["edit", "Edit", "edit_file"], { path: /path/i, old: /^old/i, new: /^new/i }) ??
    (code && viaCode("edit", { path: "path", old: "oldString", new: "newString" }))
  const steps = [
    ...(edit && task.files[0]
      ? [{ ...edit, args: { path: task.files[0].path, old: "THIS TEXT IS NOT IN THE FILE", new: "x" } }]
      : []),
    ...(write ? task.files.map((f) => ({ ...write, args: { path: f.path, content: f.content } })) : []),
  ]
  const step = messages.filter((m) => m.role === "assistant").length
  if (step >= steps.length) return { content: `Done with ${task.id}.` }
  const s = steps[step]
  const args = s.wrap ? s.wrap(s.args) : Object.fromEntries(Object.entries(s.args).map(([k, v]) => [s.params[k], v]))
  return { call: { id: `call_${step}_${Date.now()}`, name: s.name, arguments: JSON.stringify(args) } }
}

function timings(req, out) {
  const prompt = JSON.stringify([req.messages, req.tools])
  const prefix = (other) => {
    let n = 0
    while (n < prompt.length && n < other.length && prompt[n] === other[n]) n++
    return n
  }
  const common = Math.max(prefix(slot), ...saved.map(prefix))
  if (process.env.MOCK_CACHE_RAM === "1" && slot) saved.push(slot)
  slot = prompt
  const total = Math.ceil(prompt.length / 4)
  const cache_n = Math.floor(common / 4)
  const prompt_n = total - cache_n
  const predicted_n = Math.max(1, Math.ceil(out.length / 4))
  return { cache_n, prompt_n, prompt_ms: prompt_n * 10, predicted_n, predicted_ms: predicted_n * 50 }
}

http
  .createServer((req, res) => {
    const chunks = []
    req.on("data", (c) => chunks.push(c))
    req.on("end", () => {
      const url = new URL(req.url, "http://localhost")
      if (url.pathname === "/health") return res.writeHead(200).end('{"status":"ok"}')
      if (url.pathname.startsWith("/slots") && process.env.MOCK_SLOTS === "off") return res.writeHead(501).end()
      if (url.pathname === "/slots") return res.writeHead(200).end(JSON.stringify([{ id: 0, is_processing: false }]))
      if (url.pathname === "/slots/0" && req.method === "POST" && url.searchParams.get("action") === "erase") {
        const n_erased = Math.ceil(slot.length / 4)
        slot = ""
        return res.writeHead(200).end(JSON.stringify({ id_slot: 0, n_erased }))
      }
      if (req.url.endsWith("/models")) {
        res.writeHead(200, { "content-type": "application/json" })
        return res.end(JSON.stringify({ object: "list", data: [{ id: "mock", object: "model" }] }))
      }
      if (!req.url.includes("chat/completions")) return res.writeHead(404).end()
      const body = JSON.parse(Buffer.concat(chunks).toString())
      const answer = plan(body)
      const t = timings(body, answer.content ?? answer.call.arguments)
      const usage = {
        prompt_tokens: t.prompt_n + t.cache_n,
        completion_tokens: t.predicted_n,
        total_tokens: t.prompt_n + t.cache_n + t.predicted_n,
        prompt_tokens_details: { cached_tokens: t.cache_n },
      }
      const base = {
        id: `chatcmpl-${Date.now()}`,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: body.model,
      }
      const delta = answer.call
        ? {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                index: 0,
                id: answer.call.id,
                type: "function",
                function: { name: answer.call.name, arguments: answer.call.arguments },
              },
            ],
          }
        : { role: "assistant", content: answer.content }
      const finish = answer.call ? "tool_calls" : "stop"
      if (!body.stream) {
        res.writeHead(200, { "content-type": "application/json" })
        const message = {
          role: "assistant",
          content: delta.content,
          ...(answer.call ? { tool_calls: delta.tool_calls } : {}),
        }
        return res.end(
          JSON.stringify({
            ...base,
            object: "chat.completion",
            choices: [{ index: 0, message, finish_reason: finish }],
            usage,
            timings: t,
          }),
        )
      }
      res.writeHead(200, { "content-type": "text/event-stream" })
      const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
      send({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })
      send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }], timings: t })
      if (body.stream_options?.include_usage) send({ ...base, choices: [], usage, timings: t })
      res.end("data: [DONE]\n\n")
    })
  })
  .listen(port, "127.0.0.1", () => console.log(`mock model :${port}, ${tasks.length} tasks from ${tasksDir}`))
