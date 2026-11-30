#!/usr/bin/env node
// Logging proxy for an OpenAI-compatible server. Records, per chat request, the
// number of messages and tools, the size of the system prompt and tool schemas, and
// the server's own prompt/generation timings (llama.cpp `timings`).
//
//   node trace-proxy.mjs [listenPort=8090] [target=http://127.0.0.1:8080] [log=trace.jsonl]
//
// Point the harness at http://127.0.0.1:<listenPort>/v1 and read the JSONL log.
import http from "node:http"
import fs from "node:fs"

const port = Number(process.argv[2] ?? 8090)
const target = new URL(process.argv[3] ?? "http://127.0.0.1:8080")
const logPath = process.argv[4] ?? "trace.jsonl"
let n = 0

function summarize(body) {
  try {
    const req = JSON.parse(body)
    const messages = req.messages ?? []
    const system = messages.filter((m) => m.role === "system").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
    return {
      model: req.model,
      messages: messages.length,
      roles: messages.map((m) => m.role[0]).join(""),
      system_chars: system.join("").length,
      tools: (req.tools ?? []).map((t) => t.function?.name),
      tools_chars: JSON.stringify(req.tools ?? []).length,
      total_chars: body.length,
      max_tokens: req.max_tokens ?? req.max_completion_tokens,
      extra: Object.keys(req).filter((k) => !["model", "messages", "tools", "stream", "stream_options", "max_tokens", "max_completion_tokens", "temperature", "top_p", "tool_choice"].includes(k)),
    }
  } catch {
    return { total_chars: body.length }
  }
}

function timingsFrom(text) {
  // Non-streaming: one JSON object. Streaming: SSE lines; the last chunk with `timings` wins.
  let found
  for (const line of text.split("\n")) {
    const s = line.startsWith("data: ") ? line.slice(6) : line
    if (!s.includes('"timings"')) continue
    try {
      const obj = JSON.parse(s)
      if (obj.timings) found = { timings: obj.timings, usage: obj.usage }
    } catch {}
  }
  return found
}

http
  .createServer((req, res) => {
    const chunks = []
    req.on("data", (c) => chunks.push(c))
    req.on("end", () => {
      const body = Buffer.concat(chunks)
      const id = ++n
      const started = Date.now()
      const info = req.url.includes("chat/completions") ? summarize(body.toString()) : undefined
      if (process.env.TRACE_DUMP_DIR && info) fs.writeFileSync(`${process.env.TRACE_DUMP_DIR}/req-${id}.json`, body)
      const up = http.request(
        { host: target.hostname, port: target.port, path: req.url, method: req.method, headers: { ...req.headers, host: target.host } },
        (upRes) => {
          res.writeHead(upRes.statusCode ?? 502, upRes.headers)
          const out = []
          upRes.on("data", (c) => {
            out.push(c)
            res.write(c)
          })
          upRes.on("end", () => {
            res.end()
            if (!info) return
            const t = timingsFrom(Buffer.concat(out).toString())
            const entry = {
              id,
              wall_s: (Date.now() - started) / 1000,
              ...info,
              prompt_n: t?.timings?.prompt_n,
              prompt_ms: t?.timings?.prompt_ms,
              cache_n: t?.timings?.cache_n,
              predicted_n: t?.timings?.predicted_n,
              predicted_ms: t?.timings?.predicted_ms,
            }
            fs.appendFileSync(logPath, JSON.stringify(entry) + "\n")
            console.log(JSON.stringify(entry))
          })
        },
      )
      up.on("error", (e) => {
        res.writeHead(502)
        res.end(String(e))
      })
      up.end(body)
    })
  })
  .listen(port, "127.0.0.1", () => console.log(`trace proxy :${port} -> ${target.origin}, log ${logPath}`))
