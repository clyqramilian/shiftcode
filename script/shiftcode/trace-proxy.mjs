#!/usr/bin/env node
// Logging proxy for an OpenAI-compatible server. Records, per chat request, the
// number of messages and tools, the size of the system prompt and tool schemas, the
// server's own prompt/generation timings (llama.cpp `timings`, or `usage` when a server
// reports no timings), the tool calls the model made, and the results of the previous
// step's tool calls with a guess at which of them failed.
//
//   node trace-proxy.mjs [listenPort=8090] [target=http://127.0.0.1:8080] [log=trace.jsonl]
//
// Point the harness at http://127.0.0.1:<listenPort>/v1 and read the JSONL log. Port 0 picks a
// free port; the first line printed names it. TRACE_CACHE_SALT adds that `cache_salt` to every chat request, which
// servers that support it (Splash, vLLM) use to keep the request away from prefixes other clients cached.
import http from "node:http"
import fs from "node:fs"

const port = Number(process.argv[2] ?? 8090)
const target = new URL(process.argv[3] ?? "http://127.0.0.1:8080")
const logPath = process.argv[4] ?? "trace.jsonl"
let n = 0

const contentText = (content) =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((p) => p.text ?? "").join("") : ""

// Harnesses report a failed tool call to the model as the tool result's text, so this is a heuristic
// on the start of that text. It is the same for every harness, which is what comparisons need.
const FAILED =
  /^\s*(error|failed|failure|could not|cannot|unable|no match|not found|invalid|tool execution failed)\b|could not find|not found in|did not match|must match exactly|no changes made/i
// An edit whose old text was not found in the file: the edit-accuracy failure that costs a retry.
const EDIT_MISS =
  /could not find (the )?(oldString|old_string|oldText|old text|exact text|text to replace)|(oldString|old_string|oldText) (was )?not found|must match exactly/i

function summarize(body) {
  try {
    const req = JSON.parse(body)
    const messages = req.messages ?? []
    const system = messages
      .filter((m) => m.role === "system")
      .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
    // The tool messages after the last assistant message are the results of the previous step's calls.
    const lastAssistant = messages.findLastIndex((m) => m.role === "assistant")
    const names = new Map((messages[lastAssistant]?.tool_calls ?? []).map((c) => [c.id, c.function?.name]))
    const results = messages
      .slice(lastAssistant + 1)
      .filter((m) => m.role === "tool")
      .map((m) => {
        const text = contentText(m.content)
        const head = text.slice(0, 300)
        return {
          tool: names.get(m.tool_call_id),
          chars: text.length,
          failed: FAILED.test(head),
          edit_miss: EDIT_MISS.test(head),
        }
      })
    return {
      model: req.model,
      messages: messages.length,
      roles: messages.map((m) => m.role[0]).join(""),
      system_chars: system.join("").length,
      tools: (req.tools ?? []).map((t) => t.function?.name),
      tools_chars: JSON.stringify(req.tools ?? []).length,
      total_chars: body.length,
      max_tokens: req.max_tokens ?? req.max_completion_tokens,
      extra: Object.keys(req).filter(
        (k) =>
          ![
            "model",
            "messages",
            "tools",
            "stream",
            "stream_options",
            "max_tokens",
            "max_completion_tokens",
            "temperature",
            "top_p",
            "tool_choice",
          ].includes(k),
      ),
      tool_results: results.length ? results : undefined,
    }
  } catch {
    return { total_chars: body.length }
  }
}

function responseInfo(text) {
  // Non-streaming: one JSON object. Streaming: SSE lines; the last chunk with `timings` or `usage` wins.
  const found = { calls: new Map() }
  for (const line of text.split("\n")) {
    const s = line.startsWith("data: ") ? line.slice(6) : line
    if (!s.startsWith("{")) continue
    try {
      const obj = JSON.parse(s)
      if (obj.timings) found.timings = obj.timings
      if (obj.usage) found.usage = obj.usage
      const choice = obj.choices?.[0]
      for (const call of choice?.delta?.tool_calls ?? choice?.message?.tool_calls ?? [])
        if (call.function?.name) found.calls.set(call.index ?? found.calls.size, call.function.name)
      if (choice?.finish_reason) found.finish = choice.finish_reason
    } catch {}
  }
  return found
}

function salted(body) {
  const salt = process.env.TRACE_CACHE_SALT
  if (!salt) return body
  try {
    return Buffer.from(JSON.stringify({ ...JSON.parse(body.toString()), cache_salt: salt }))
  } catch {
    return body
  }
}

const server = http
  .createServer((req, res) => {
    const chunks = []
    req.on("data", (c) => chunks.push(c))
    req.on("end", () => {
      const received = Buffer.concat(chunks)
      const body = req.url.includes("chat/completions") ? salted(received) : received
      const id = ++n
      const started = Date.now()
      const info = req.url.includes("chat/completions") ? summarize(body.toString()) : undefined
      if (process.env.TRACE_DUMP_DIR && info) fs.writeFileSync(`${process.env.TRACE_DUMP_DIR}/req-${id}.json`, body)
      const up = http.request(
        {
          host: target.hostname,
          port: target.port,
          path: req.url,
          method: req.method,
          headers: {
            ...req.headers,
            host: target.host,
            ...(req.headers["content-length"] ? { "content-length": body.length } : {}),
          },
        },
        (upRes) => {
          res.writeHead(upRes.statusCode ?? 502, upRes.headers)
          const out = []
          let ttft
          upRes.on("data", (c) => {
            // The first chunk with output, not the role or progress chunks a server sends before it.
            if (info && ttft === undefined && /"(content|reasoning_content|reasoning|arguments)":"[^"]/.test(String(c)))
              ttft = Date.now() - started
            out.push(c)
            res.write(c)
          })
          upRes.on("end", () => {
            res.end()
            if (!info) return
            const r = responseInfo(Buffer.concat(out).toString())
            const t = r.timings
            const entry = {
              id,
              started: new Date(started).toISOString(),
              wall_s: (Date.now() - started) / 1000,
              status: upRes.statusCode,
              ...info,
              // llama.cpp's prompt_n counts only the tokens it had to process; usage counts the whole prompt.
              prompt_n: t
                ? t.prompt_n
                : r.usage && r.usage.prompt_tokens - (r.usage.prompt_tokens_details?.cached_tokens ?? 0),
              prompt_ms: t?.prompt_ms,
              cache_n: t ? t.cache_n : r.usage?.prompt_tokens_details?.cached_tokens,
              predicted_n: t?.predicted_n ?? r.usage?.completion_tokens,
              predicted_ms: t?.predicted_ms,
              reasoning_n: r.usage?.completion_tokens_details?.reasoning_tokens,
              ttft_ms: ttft,
              timings: Boolean(t),
              finish: r.finish,
              tool_calls: r.calls.size ? [...r.calls.values()] : undefined,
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
  .listen(port, "127.0.0.1", () =>
    console.log(`trace proxy :${server.address().port} -> ${target.origin}, log ${logPath}`),
  )
