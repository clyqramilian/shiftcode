#!/usr/bin/env node
// Runs the eval tasks against one or more harness configs and records pass/fail, time, tokens and tool failures per
// run. See docs/shiftcode/benchmark.md.
//
//   node script/shiftcode/eval/run.mjs --harness shiftcode --harness opencode
//     [--target http://127.0.0.1:8000] [--runs 3] [--jobs 1] [--tasks a,b] [--out dir] [--timeout 900] [--keep]
//     [--warm | --reset salt|slots|restart [--restart-cmd '<shell command>']]
//   node script/shiftcode/eval/run.mjs --selftest
//
// Every run gets a fresh copy of the task's repo and a fresh sandbox for the harness's config, data, state and cache,
// so nothing you have installed is read or changed. A harness that talks to an OpenAI-compatible server goes through
// trace-proxy.mjs. One marked `"proxy": false` (a subscription provider, say) is measured from its own JSON events.
//
// Runs start cold unless --warm. `--reset salt` (default) gives each run its own `cache_salt`; `slots` erases
// llama.cpp's slots; `restart` runs --restart-cmd and waits. Each result records the cached tokens of its first
// request, and a cold run that has any prints a warning. Raise --jobs only for hosted models: on a local server
// parallel runs measure each other.
import { spawn, spawnSync, execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { report } from "./report.mjs"

const here = import.meta.dirname
const repoRoot = path.resolve(here, "../../..")
const args = parseArgs(process.argv.slice(2))
const tasks = loadTasks(args.tasks)
// A provider without a proxy manages its own cache, which no run can reset.
const cacheOf = (harness) => (harness.proxy === false ? "provider" : args.warm ? "warm" : "cold")
const reset = args.warm ? "none" : args.reset

if (args.selftest) process.exit(selftest(tasks) ? 0 : 1)
await main()

async function main() {
  if (!args.harness.length) fail("Pass at least one --harness (a name in harnesses/ or a path), or --selftest.")
  const harnesses = args.harness.map(loadHarness)
  for (const harness of harnesses) {
    const bin = String(substitute(harness.cmd[0], substitute(harness.vars, { repo: repoRoot, userHome: os.homedir() })))
    if (spawnSync("sh", ["-c", 'command -v "$1"', "sh", bin]).status !== 0)
      fail(`${harness.label}: cannot run ${bin}. Install it, or pass --var ${harness.label}.bin=<path>.`)
  }
  const out = path.resolve(args.out ?? path.join(here, "results", new Date().toISOString().replace(/[:.]/g, "-")))
  fs.mkdirSync(out, { recursive: true })
  const resultsPath = path.join(out, "results.jsonl")
  const done = new Set(readJsonl(resultsPath).map((r) => `${r.harness}/${r.cache ?? "warm"}/${r.task}/${r.run}`))
  const proxied = harnesses.some((harness) => harness.proxy !== false)
  if (proxied && !(await reachable(args.target)))
    fail(`No OpenAI-compatible server answers at ${args.target}/v1/models.`)
  if (proxied && reset === "slots" && !(await eraseSlots()))
    fail(
      `${args.target} does not let the runner erase its slots. llama.cpp serves POST /slots/<id>?action=erase only ` +
        "when started with --slot-save-path. Use --reset salt, --reset restart or --warm.",
    )
  for (const harness of harnesses) harness.template = await setup(harness, out)
  console.log(
    `${tasks.length} tasks x ${harnesses.length} harnesses x ${args.runs} runs, ${args.jobs} at a time -> ${out}`,
  )

  // Runs interleave harnesses, so drift on the machine or the service spreads across configs. The first harness of
  // each pair alternates, so neither always goes first.
  const queue = []
  for (let run = 1; run <= args.runs; run++)
    for (const [index, task] of tasks.entries()) {
      const missing = missingTools(task)
      if (missing.length) {
        console.log(`skip ${task.id}: needs ${missing.join(", ")}`)
        continue
      }
      const shift = (run + index) % harnesses.length
      for (const harness of [...harnesses.slice(shift), ...harnesses.slice(0, shift)])
        if (!done.has(`${harness.label}/${cacheOf(harness)}/${task.id}/${run}`)) queue.push({ task, harness, run })
    }
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const result = await runOne(next.task, next.harness, next.run, out)
      if (result.slept) {
        console.log(`SLEPT ${result.harness} ${result.task} #${result.run}: the machine slept during it, not recorded`)
        continue
      }
      // Killed from outside, not by the timeout: it says nothing about the harness, so a rerun with --out repeats it.
      if (!result.timed_out && (result.exit_code === null || result.exit_code > 128)) {
        console.log(`KILLED ${result.harness} ${result.task} #${result.run}: not recorded`)
        continue
      }
      fs.appendFileSync(resultsPath, JSON.stringify(result) + "\n")
      console.log(
        `${result.pass ? "PASS" : "FAIL"} ${result.harness} ${result.task} #${result.run}: ${result.wall_s.toFixed(0)} s, ` +
          `${result.requests} requests, ${result.prompt_tokens} new + ${result.cached_tokens} cached, ` +
          `${result.gen_tokens} out, ${result.tool_calls} tools, ${result.tool_errors} errors, ` +
          `${result.edit_misses} edit misses${result.timed_out ? ", TIMED OUT" : ""}`,
      )
      if (result.cache === "cold" && result.first_cached_tokens > 0)
        console.log(`  warning: this cold run's first request reused ${result.first_cached_tokens} cached tokens.`)
    }
  }
  await Promise.all(Array.from({ length: args.jobs }, work))

  const md = report(readJsonl(resultsPath))
  fs.writeFileSync(path.join(out, "report.md"), md)
  console.log("\n" + md)
}

// A harness's `setup` commands run once, in a sandbox every run then starts from as a copy: sign-in markers, say.
async function setup(harness, out) {
  const template = path.join(out, "sandboxes", harness.label)
  fs.rmSync(template, { recursive: true, force: true })
  fs.mkdirSync(template, { recursive: true })
  const vars = {
    ...substitute(harness.vars, { repo: repoRoot, userHome: os.homedir() }),
    repo: repoRoot,
    userHome: os.homedir(),
    sandbox: template,
    baseURL: "",
  }
  for (const [file, content] of Object.entries(harness.files ?? {}))
    writeFile(template, file, substitute(content, vars))
  for (const command of harness.setup ?? []) {
    const [cmd, ...rest] = substitute(command, vars)
    const done = await exec(cmd, rest, { cwd: template, env: environment(harness, vars), timeout: 120_000 })
    if (done.code !== 0) fail(`${harness.label}: setup failed\n${done.stdout}${done.stderr}`)
  }
  return template
}

function writeFile(root, file, content) {
  const target = path.join(root, file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, typeof content === "string" ? content : JSON.stringify(content))
}

// The caller's environment without its own harness settings, plus the harness's.
function environment(harness, vars) {
  const own = Object.entries(substitute(harness.env ?? {}, vars)).map(([k, v]) => [
    k,
    typeof v === "string" ? v : JSON.stringify(v),
  ])
  const inherited = Object.entries(process.env).filter(
    ([key]) => !/^(OPENCODE|SHIFTCODE|PI|OPPI|CLAUDE|CLAUDECODE)(_|$)/.test(key),
  )
  return { ...Object.fromEntries(inherited), ...Object.fromEntries(own) }
}

async function runOne(task, harness, run, out) {
  const dir = path.join(out, "runs", harness.label, cacheOf(harness), task.id, String(run))
  fs.mkdirSync(dir, { recursive: true })
  const proxied = harness.proxy !== false
  if (proxied && reset === "slots" && !(await eraseSlots()))
    fail(`Erasing the server's slots failed before ${task.id} #${run}.`)
  if (proxied && reset === "restart") await restartServer()
  const workdir = prepare(task)
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "shiftcode-sandbox-"))
  fs.cpSync(harness.template, sandbox, { recursive: true })
  fs.mkdirSync(path.join(sandbox, "home"), { recursive: true })
  const tracePath = path.join(dir, "trace.jsonl")
  fs.rmSync(tracePath, { force: true })
  const salt = reset === "salt" ? `${path.basename(out)}/${harness.label}/${task.id}/${run}/${Date.now()}` : ""
  const proxy = proxied ? await startProxy(0, tracePath, salt) : undefined
  const vars = {
    ...substitute(harness.vars, { repo: repoRoot, userHome: os.homedir() }),
    prompt: task.prompt,
    workdir,
    sandbox,
    userHome: os.homedir(),
    repo: repoRoot,
    baseURL: proxy ? `http://127.0.0.1:${proxy.port}/v1` : "",
  }
  // Files name the proxy's port, so they are written again for each run.
  for (const [file, content] of Object.entries(harness.files ?? {})) writeFile(sandbox, file, substitute(content, vars))
  const [cmd, ...cmdArgs] = substitute(harness.cmd, vars)
  const timeout = (task.timeout ?? args.timeout) * 1000
  const started = Date.now()
  const agent = await exec(cmd, cmdArgs, { cwd: workdir, env: environment(harness, vars), timeout, memory: true })
  const wall_s = (Date.now() - started) / 1000
  if (proxy) await new Promise((resolve) => proxy.process.once("exit", resolve).kill())
  fs.writeFileSync(path.join(dir, "stdout.txt"), agent.stdout)
  fs.writeFileSync(path.join(dir, "stderr.txt"), agent.stderr)
  const diff = spawnSync("git", ["diff", "HEAD"], { cwd: workdir, encoding: "utf8" })
  fs.writeFileSync(path.join(dir, "changes.diff"), diff.stdout ?? "")

  // Hidden tests overwrite same-named files, so an agent that edited the visible tests is still
  // judged by the originals.
  fs.cpSync(path.join(task.dir, "hidden"), workdir, { recursive: true })
  const test = await exec("sh", ["-c", task.test], { cwd: workdir, env: process.env, timeout: 300_000 })
  fs.writeFileSync(path.join(dir, "test.txt"), test.stdout + test.stderr)

  const trace = readJsonl(tracePath)
  const piEvents = harness.output === "pi-json"
  const usage = proxied ? proxyUsage(trace) : piEvents ? piUsage(agent.stdout) : eventUsage(agent.stdout, sandbox)
  const tools =
    harness.output === "opencode-json"
      ? opencodeTools(agent.stdout)
      : piEvents
        ? piTools(agent.stdout)
        : proxyTools(trace)
  if (!args.keep) for (const item of [workdir, sandbox]) fs.rmSync(item, { recursive: true, force: true })
  return {
    task: task.id,
    harness: harness.label,
    run,
    cache: cacheOf(harness),
    cache_reset: proxied ? reset : "none",
    started: new Date(started).toISOString(),
    pass: test.code === 0,
    exit_code: agent.code,
    timed_out: agent.timedOut,
    ...(agent.slept ? { slept: true } : {}),
    wall_s,
    ...usage,
    ...tools,
    harness_peak_rss_mb: agent.peakRssMb,
    source: proxied ? "proxy" : "events",
  }
}

function total(items, key) {
  return items.reduce((n, item) => n + (item[key] ?? 0), 0)
}

function proxyUsage(trace) {
  const first = trace.find((t) => t.tools?.length)
  return {
    requests: trace.length,
    side_requests: trace.filter((t) => !t.tools?.length).length,
    prompt_tokens: total(trace, "prompt_n"),
    cached_tokens: total(trace, "cache_n"),
    prefill_s: total(trace, "prompt_ms") / 1000,
    gen_tokens: total(trace, "predicted_n"),
    reasoning_tokens: total(trace, "reasoning_n"),
    gen_s: total(trace, "predicted_ms") / 1000,
    ttft_first_ms: first?.ttft_ms,
    ttft_ms: trace.flatMap((t) => (t.tools?.length && t.ttft_ms !== undefined ? [t.ttft_ms] : [])),
    first_prompt_tokens: first ? (first.prompt_n ?? 0) + (first.cache_n ?? 0) : 0,
    first_cached_tokens: trace[0]?.cache_n ?? 0,
    max_prompt_tokens: Math.max(0, ...trace.map((t) => (t.prompt_n ?? 0) + (t.cache_n ?? 0))),
    tool_output_chars: trace.flatMap((t) => t.tool_results ?? []).reduce((n, r) => n + r.chars, 0),
    server_timings: trace.length > 0 && trace.every((t) => t.timings),
    http_errors: trace.filter((t) => t.status !== 200).length,
  }
}

// Without a proxy: the usage the provider reported for each step, and first-token times from the sandbox's database.
// Title and other side requests are not in these events, so `side_requests` stays unset rather than claiming none.
function eventUsage(stdout, sandbox) {
  const list = events(stdout)
  const ttft = firstTokens(sandbox)
  return {
    ...stepUsage(
      list
        .filter((e) => e.type === "step_finish")
        .map(({ part: { tokens: t } }) => ({
          // What the provider had to process: uncached input and what it wrote to its cache.
          fresh: (t.input ?? 0) + (t.cache?.write ?? 0),
          cached: t.cache?.read ?? 0,
          output: (t.output ?? 0) + (t.reasoning ?? 0),
          reasoning: t.reasoning ?? 0,
        })),
    ),
    ttft_first_ms: ttft[0],
    ttft_ms: ttft,
    tool_output_chars: list
      .filter((e) => e.type === "tool_use")
      .reduce((n, e) => n + String(e.part.state.output ?? e.part.state.error ?? "").length, 0),
    errors: list.filter((e) => e.type === "error").length,
  }
}

// Pi's `--mode json`. Its events carry no time of the first token, so none is reported. The bridge gives reasoning
// tokens inside `output`.
function piUsage(stdout) {
  const list = events(stdout)
  const replies = list.flatMap((e) => (e.type === "message_end" && e.message.role === "assistant" ? [e.message] : []))
  return {
    ...stepUsage(
      replies.map(({ usage: u }) => ({
        fresh: (u.input ?? 0) + (u.cacheWrite ?? 0),
        cached: u.cacheRead ?? 0,
        output: u.output ?? 0,
        reasoning: u.reasoning ?? 0,
      })),
    ),
    tool_output_chars: list
      .filter((e) => e.type === "tool_execution_end")
      .flatMap((e) => e.result?.content ?? [])
      .reduce((n, part) => n + (part.text?.length ?? 0), 0),
    errors: replies.filter((message) => message.stopReason === "error").length,
  }
}

function piTools(stdout) {
  const calls = events(stdout).filter((e) => e.type === "tool_execution_end")
  // A command that ran and exited non-zero is an answer, not a failed call; OpenCode does not count those either.
  const failed = calls.filter(
    (e) =>
      e.isError && e.result?.structuredContent?.exit_code === undefined && !/exit code|exited with/i.test(piText(e)),
  )
  return {
    tool_calls: calls.length,
    tool_errors: failed.length,
    edit_misses: failed.filter((e) => e.toolName === "edit").length,
  }
}

function piText(e) {
  return (e.result?.content ?? []).map((part) => part.text ?? "").join("")
}

function stepUsage(rows) {
  return {
    requests: rows.length,
    prompt_tokens: total(rows, "fresh"),
    cached_tokens: total(rows, "cached"),
    gen_tokens: total(rows, "output"),
    reasoning_tokens: total(rows, "reasoning"),
    first_prompt_tokens: rows[0] ? rows[0].fresh + rows[0].cached : 0,
    first_cached_tokens: rows[0]?.cached ?? 0,
    max_prompt_tokens: Math.max(0, ...rows.map((r) => r.fresh + r.cached)),
  }
}

function firstTokens(sandbox) {
  const files = fs.globSync("**/*.db", { cwd: sandbox }).map((file) => path.join(sandbox, file))
  return files.flatMap((file) => {
    try {
      const db = new DatabaseSync(file, { readOnly: true })
      const rows = db.prepare("select data from session_message where type = 'assistant' order by seq").all()
      db.close()
      return rows.flatMap((row) => {
        const time = JSON.parse(row.data).time
        return time?.firstToken === undefined ? [] : [time.firstToken - time.created]
      })
    } catch {
      return []
    }
  })
}

function events(stdout) {
  return stdout.split("\n").flatMap((line) => {
    if (!line.startsWith("{")) return []
    try {
      return [JSON.parse(line)]
    } catch {
      return []
    }
  })
}

// shiftcode and opencode with --format json report each tool call's status, and Code Mode's
// `execute` lists the calls it made inside, so these counts are exact.
function opencodeTools(stdout) {
  const calls = events(stdout)
    .filter((e) => e.type === "tool_use")
    .flatMap((e) => {
      const inner = e.part.state.metadata?.metadata?.toolCalls
      if (inner?.length) return inner.map((c) => ({ tool: c.tool, failed: c.status === "error" }))
      return [{ tool: e.part.tool, failed: e.part.state.status === "error" }]
    })
  return {
    tool_calls: calls.length,
    tool_errors: calls.filter((c) => c.failed).length,
    edit_misses: calls.filter((c) => c.failed && /edit|patch/i.test(c.tool)).length,
  }
}

// Any other harness: the tool calls the model made and the proxy's guess at which results failed.
function proxyTools(trace) {
  const results = trace.flatMap((t) => t.tool_results ?? [])
  return {
    tool_calls: trace.reduce((n, t) => n + (t.tool_calls?.length ?? 0), 0),
    tool_errors: results.filter((r) => r.failed).length,
    edit_misses: results.filter((r) => r.edit_miss).length,
  }
}

function prepare(task) {
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), `shiftcode-eval-${task.id}-`))
  fs.cpSync(path.join(task.dir, "repo"), workdir, { recursive: true })
  const git = (...a) =>
    spawnSync("git", ["-c", "user.name=eval", "-c", "user.email=eval@localhost", ...a], { cwd: workdir })
  git("init", "-q")
  git("add", "-A")
  git("commit", "-qm", "Initial commit")
  return workdir
}

function startProxy(port, logPath, salt) {
  const child = spawn(
    process.execPath,
    [path.join(here, "..", "trace-proxy.mjs"), String(port), args.target, logPath],
    {
      stdio: ["ignore", "pipe", "inherit"],
      env: { ...process.env, TRACE_CACHE_SALT: salt },
    },
  )
  return new Promise((resolve, reject) => {
    child.stdout.once("data", (line) => {
      const found = /:(\d+) ->/.exec(String(line))
      if (!found) return reject(new Error(`trace proxy: ${line}`))
      child.stdout.resume()
      resolve({ process: child, port: Number(found[1]) })
    })
    child.once("exit", (code) => reject(new Error(`trace proxy exited with ${code}`)))
  })
}

function exec(cmd, cmdArgs, options) {
  return new Promise((resolve) => {
    // Its own process group, so a timeout also stops the harness's servers and shells.
    const child = spawn(cmd, cmdArgs, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    })
    const stdout = []
    const stderr = []
    let timedOut = false
    // Timers stop while the machine sleeps, so a long gap between ticks means the run says nothing about the harness.
    let slept = false
    let tick = Date.now()
    const watch = setInterval(() => {
      if (Date.now() - tick > 20_000) slept = true
      tick = Date.now()
    }, 1000)
    // Resident memory of the harness and everything it started, sampled twice a second.
    let peakRssKb = 0
    const sampler = options.memory
      ? setInterval(() => {
          execFile("ps", ["-A", "-o", "pid=,ppid=,rss="], (error, text) => {
            if (!error) peakRssKb = Math.max(peakRssKb, treeRss(child.pid, text))
          })
        }, 500)
      : undefined
    child.stdout.on("data", (c) => stdout.push(c))
    child.stderr.on("data", (c) => stderr.push(c))
    const timer = setTimeout(() => {
      timedOut = true
      kill(child, "SIGTERM")
      setTimeout(() => kill(child, "SIGKILL"), 5000).unref()
    }, options.timeout)
    const finish = (code) => {
      clearTimeout(timer)
      clearInterval(sampler)
      clearInterval(watch)
      resolve({
        code,
        timedOut,
        slept,
        peakRssMb: Math.round(peakRssKb / 1024),
        stdout: Buffer.concat(stdout).toString(),
        stderr: Buffer.concat(stderr).toString(),
      })
    }
    child.on("error", (e) => {
      stderr.push(Buffer.from(String(e)))
      finish(-1)
    })
    child.on("close", finish)
  })
}

function treeRss(root, text) {
  const rows = text
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number))
  const children = Map.groupBy(rows, (row) => row[1])
  const visit = (pid) => (children.get(pid) ?? []).reduce((sum, row) => sum + row[2] + visit(row[0]), 0)
  return (rows.find((row) => row[0] === root)?.[2] ?? 0) + visit(root)
}

function kill(child, signal) {
  try {
    process.kill(-child.pid, signal)
  } catch {}
}

// Replaces {name} in every string. A string that is exactly one placeholder takes the value's own
// type, so `"limit": { "context": "{context}" }` stays a number.
function substitute(value, vars) {
  if (typeof value === "string") {
    const whole = /^\{(\w+)\}$/.exec(value)
    if (whole && whole[1] in vars) return vars[whole[1]]
    return value.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m))
  }
  if (Array.isArray(value)) return value.map((v) => substitute(v, vars))
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [String(substitute(k, vars)), substitute(v, vars)]))
  return value
}

// Erases every slot's KV cache, so the next request has to process its whole prompt again.
async function eraseSlots() {
  const slots = await fetch(new URL("/slots", args.target), { signal: AbortSignal.timeout(10_000) })
    .then((r) => (r.ok ? r.json() : undefined))
    .catch(() => undefined)
  const ids = Array.isArray(slots) ? slots.map((slot) => slot.id) : [0]
  const erased = await Promise.all(
    ids.map((id) =>
      fetch(new URL(`/slots/${id}?action=erase`, args.target), { method: "POST", signal: AbortSignal.timeout(60_000) })
        .then((r) => r.ok)
        .catch(() => false),
    ),
  )
  return erased.every(Boolean)
}

// --restart-cmd must have stopped the old server when it returns; the runner then waits for the new
// one to finish loading.
async function restartServer() {
  const restarted = spawnSync("sh", ["-c", args.restartCmd], { stdio: "inherit" })
  if (restarted.status !== 0) fail(`--restart-cmd exited with ${restarted.status}`)
  const deadline = Date.now() + 600_000
  while (Date.now() < deadline) {
    if (await ready()) return
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  fail(`${args.target} did not answer within 10 minutes of --restart-cmd`)
}

// llama.cpp's /health answers 503 while the model loads; servers without /health fall back to the model list.
async function ready() {
  const health = await fetch(new URL("/health", args.target), { signal: AbortSignal.timeout(2000) }).catch(
    () => undefined,
  )
  if (health?.status === 404) return reachable(args.target)
  return Boolean(health?.ok)
}

async function reachable(target) {
  try {
    return (await fetch(new URL("/v1/models", target), { signal: AbortSignal.timeout(5000) })).ok
  } catch {
    return false
  }
}

function selftest(tasks) {
  // A task is sound when its hidden tests fail on the starting repo and pass with solution/ applied.
  const results = tasks.map((task) => {
    const check = (withSolution) => {
      const workdir = prepare(task)
      if (withSolution) fs.cpSync(path.join(task.dir, "solution"), workdir, { recursive: true })
      fs.cpSync(path.join(task.dir, "hidden"), workdir, { recursive: true })
      const r = spawnSync("sh", ["-c", task.test], { cwd: workdir, encoding: "utf8", timeout: 300_000 })
      fs.rmSync(workdir, { recursive: true, force: true })
      return { pass: r.status === 0, output: (r.stdout ?? "") + (r.stderr ?? "") }
    }
    const missing = missingTools(task)
    if (missing.length) {
      console.log(`skip  ${task.id}: needs ${missing.join(", ")}`)
      return true
    }
    const before = check(false)
    const after = check(true)
    const ok = !before.pass && after.pass
    console.log(
      `${ok ? "ok   " : "BAD  "} ${task.id}: hidden tests ${before.pass ? "pass" : "fail"} before, ${after.pass ? "pass" : "fail"} with solution`,
    )
    if (!after.pass) console.log(after.output.split("\n").slice(-30).join("\n"))
    return ok
  })
  return results.every(Boolean)
}

function missingTools(task) {
  return (task.requires ?? []).filter((bin) => spawnSync("sh", ["-c", `command -v ${bin}`]).status !== 0)
}

function loadTasks(filter) {
  const root = path.join(here, "tasks")
  const ids = fs
    .readdirSync(root)
    .filter((id) => fs.existsSync(path.join(root, id, "task.json")))
    .sort()
  const wanted = filter ? filter.split(",") : ids
  const unknown = wanted.filter((id) => !ids.includes(id))
  if (unknown.length) fail(`Unknown task: ${unknown.join(", ")}. Tasks: ${ids.join(", ")}`)
  return wanted.map((id) => ({
    id,
    dir: path.join(root, id),
    prompt: fs.readFileSync(path.join(root, id, "prompt.md"), "utf8").trim(),
    ...JSON.parse(fs.readFileSync(path.join(root, id, "task.json"), "utf8")),
  }))
}

// "--harness shiftcode" loads harnesses/shiftcode.json as label "shiftcode"; "--harness new=path"
// loads a file under another label. "--var key=value" sets a placeholder for every harness and
// "--var label.key=value" for one.
function loadHarness(spec) {
  const [label, ref] = spec.includes("=") ? spec.split(/=(.*)/s) : [path.basename(spec, ".json"), spec]
  const file = fs.existsSync(ref) ? ref : path.join(here, "harnesses", `${ref}.json`)
  if (!fs.existsSync(file)) fail(`No harness config ${ref} (looked for ${file})`)
  const config = JSON.parse(fs.readFileSync(file, "utf8"))
  const vars = { ...config.vars }
  for (const [key, value] of args.vars) {
    const scoped = /^([^.]+)\.(.+)$/.exec(key)
    if (scoped && scoped[1] !== label) continue
    vars[scoped ? scoped[2] : key] = /^\d+$/.test(value) ? Number(value) : value
  }
  return { ...config, label, vars }
}

function parseArgs(argv) {
  const out = { harness: [], vars: [], runs: 3, jobs: 1, reset: "salt", timeout: 900, target: "http://127.0.0.1:8000" }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    const value = () => argv[++i] ?? fail(`${flag} needs a value`)
    if (flag === "--harness") out.harness.push(value())
    else if (flag === "--var") out.vars.push(value().split(/=(.*)/s).slice(0, 2))
    else if (flag === "--target") out.target = value().replace(/\/+(v1\/?)?$/, "")
    else if (flag === "--runs") out.runs = Number(value())
    else if (flag === "--jobs") out.jobs = Number(value())
    else if (flag === "--reset") out.reset = value()
    else if (flag === "--timeout") out.timeout = Number(value())
    else if (flag === "--tasks") out.tasks = value()
    else if (flag === "--out") out.out = value()
    else if (flag === "--keep") out.keep = true
    else if (flag === "--warm") out.warm = true
    else if (flag === "--restart-cmd") out.restartCmd = value()
    else if (flag === "--selftest") out.selftest = true
    else
      fail(
        `Unknown option ${flag}. See the comment at the top of ${path.relative(process.cwd(), import.meta.filename)}.`,
      )
  }
  if (!["salt", "slots", "restart"].includes(out.reset)) fail("--reset takes salt, slots or restart.")
  if (out.reset === "restart" && !out.restartCmd) fail("--reset restart needs --restart-cmd.")
  return out
}

function readJsonl(file) {
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

function fail(message) {
  console.error(message)
  process.exit(2)
}
