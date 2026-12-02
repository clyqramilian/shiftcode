#!/usr/bin/env node
// Runs the eval tasks against one or more harness configs and records pass/fail, time, prompt
// processing and tool failures per run. See README.md ("Benchmark") for how to use it.
//
//   node script/shiftcode/eval/run.mjs --harness shiftcode [--harness new=shiftcode --var new.bin=...]
//     [--target http://127.0.0.1:8080] [--runs 3] [--tasks a,b] [--out dir] [--timeout 900] [--keep]
//     [--warm | --restart-cmd '<shell command>']
//   node script/shiftcode/eval/run.mjs --selftest
//
// Every run starts with a cold server: before it, the runner erases the server's slots (llama.cpp
// `POST /slots/<id>?action=erase`), or runs --restart-cmd and waits for the server to answer again.
// --warm keeps whatever the server has cached. Results record which, and the report keeps them apart.
//
// Each run copies a task's repo/ to a temp git repo, starts trace-proxy.mjs in front of --target,
// runs the harness there with the task's prompt, then copies in the task's hidden/ tests (which the
// agent never sees) and runs the task's test command. Results go to <out>/results.jsonl, one line per
// run, and a rerun with the same --out skips runs already recorded. report.mjs summarizes them.
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { report } from "./report.mjs"

const here = import.meta.dirname
const repoRoot = path.resolve(here, "../../..")
const args = parseArgs(process.argv.slice(2))
const tasks = loadTasks(args.tasks)
const cache = args.warm ? "warm" : "cold"
const reset = args.warm ? "none" : args.restartCmd ? "restart" : "slot-erase"

if (args.selftest) process.exit(selftest(tasks) ? 0 : 1)
await main()

async function main() {
  if (!args.harness.length) fail("Pass at least one --harness (a name in harnesses/ or a path), or --selftest.")
  const harnesses = args.harness.map(loadHarness)
  for (const harness of harnesses) {
    const bin = String(substitute(harness.cmd[0], substitute(harness.vars, { repo: repoRoot })))
    if (spawnSync("sh", ["-c", 'command -v "$1"', "sh", bin]).status !== 0)
      fail(`${harness.label}: cannot run ${bin}. Install it, or pass --var ${harness.label}.bin=<path>.`)
  }
  const out = path.resolve(args.out ?? path.join(here, "results", new Date().toISOString().replace(/[:.]/g, "-")))
  fs.mkdirSync(out, { recursive: true })
  const resultsPath = path.join(out, "results.jsonl")
  const done = new Set(readJsonl(resultsPath).map((r) => `${r.harness}/${r.cache ?? "warm"}/${r.task}/${r.run}`))
  if (!(await reachable(args.target))) fail(`No OpenAI-compatible server answers at ${args.target}/v1/models.`)
  if (reset === "slot-erase" && !(await eraseSlots()))
    fail(
      `${args.target} does not let the runner erase its slots, so runs cannot start cold. llama.cpp serves ` +
        "POST /slots/<id>?action=erase only when started with --slot-save-path. Start it that way, pass " +
        "--restart-cmd '<command that restarts the server>', or pass --warm.",
    )
  console.log(`${tasks.length} tasks x ${harnesses.length} harnesses x ${args.runs} runs -> ${out}`)

  // Runs interleave harnesses and tasks, so slow drift on the machine (heat, other load) spreads
  // across configs instead of landing on whichever ran last.
  for (let run = 1; run <= args.runs; run++)
    for (const task of tasks)
      for (const harness of harnesses) {
        if (done.has(`${harness.label}/${cache}/${task.id}/${run}`)) continue
        const missing = missingTools(task)
        if (missing.length) {
          console.log(`skip ${task.id}: needs ${missing.join(", ")}`)
          continue
        }
        const result = await runOne(task, harness, run, out)
        fs.appendFileSync(resultsPath, JSON.stringify(result) + "\n")
        console.log(
          `${result.pass ? "PASS" : "FAIL"} ${harness.label} ${task.id} #${run}: ${result.wall_s.toFixed(0)} s, ` +
            `${result.requests} requests, prefill ${result.prefill_s.toFixed(1)} s (${result.prompt_tokens} new + ` +
            `${result.cached_tokens} cached tokens), ${result.gen_tokens} generated, ${result.tool_errors} tool errors, ` +
            `${result.edit_misses} edit misses${result.timed_out ? ", TIMED OUT" : ""}`,
        )
        if (cache === "cold" && result.first_cached_tokens > 0)
          console.log(
            `  warning: this cold run's first request reused ${result.first_cached_tokens} cached tokens. ` +
              (reset === "restart"
                ? "Check that --restart-cmd really stops the server."
                : "The server kept prompt state after the slot erase (llama.cpp's --cache-ram prompt cache " +
                  "survives it); use --restart-cmd for a fully cold start."),
          )
      }

  const md = report(readJsonl(resultsPath))
  fs.writeFileSync(path.join(out, "report.md"), md)
  console.log("\n" + md)
}

async function runOne(task, harness, run, out) {
  const dir = path.join(out, "runs", harness.label, cache, task.id, String(run))
  fs.mkdirSync(dir, { recursive: true })
  if (reset === "slot-erase" && !(await eraseSlots()))
    fail(`Erasing the server's slots failed before ${task.id} #${run}.`)
  if (reset === "restart") await restartServer()
  const workdir = prepare(task)
  const tracePath = path.join(dir, "trace.jsonl")
  fs.rmSync(tracePath, { force: true })
  const proxy = await startProxy(harness.proxyPort ?? 0, tracePath)
  const vars = {
    ...substitute(harness.vars, { repo: repoRoot }),
    prompt: task.prompt,
    workdir,
    repo: repoRoot,
    baseURL: `http://127.0.0.1:${proxy.port}/v1`,
  }
  const [cmd, ...cmdArgs] = substitute(harness.cmd, vars)
  const env = Object.fromEntries(
    Object.entries(substitute(harness.env ?? {}, vars)).map(([k, v]) => [
      k,
      typeof v === "string" ? v : JSON.stringify(v),
    ]),
  )
  const timeout = (task.timeout ?? args.timeout) * 1000
  const started = Date.now()
  const agent = await exec(cmd, cmdArgs, { cwd: workdir, env: { ...process.env, ...env }, timeout })
  const wall_s = (Date.now() - started) / 1000
  // Wait for the port to be free again: pi's config uses a fixed one.
  await new Promise((resolve) => proxy.process.once("exit", resolve).kill())
  fs.writeFileSync(path.join(dir, "stdout.txt"), agent.stdout)
  fs.writeFileSync(path.join(dir, "stderr.txt"), agent.stderr)

  // Hidden tests overwrite same-named files, so an agent that edited the visible tests is still
  // judged by the originals.
  fs.cpSync(path.join(task.dir, "hidden"), workdir, { recursive: true })
  const test = await exec("sh", ["-c", task.test], { cwd: workdir, env: process.env, timeout: 300_000 })
  fs.writeFileSync(path.join(dir, "test.txt"), test.stdout + test.stderr)
  if (!args.keep) fs.rmSync(workdir, { recursive: true, force: true })

  const trace = readJsonl(tracePath)
  const tools = harness.output === "opencode-json" ? opencodeTools(agent.stdout) : proxyTools(trace)
  const sum = (key) => trace.reduce((n, t) => n + (t[key] ?? 0), 0)
  const first = trace.find((t) => t.tools?.length)
  return {
    task: task.id,
    harness: harness.label,
    run,
    cache,
    cache_reset: reset,
    pass: test.code === 0,
    exit_code: agent.code,
    timed_out: agent.timedOut,
    wall_s,
    requests: trace.length,
    side_requests: trace.filter((t) => !t.tools?.length).length,
    prompt_tokens: sum("prompt_n"),
    cached_tokens: sum("cache_n"),
    prefill_s: sum("prompt_ms") / 1000,
    gen_tokens: sum("predicted_n"),
    gen_s: sum("predicted_ms") / 1000,
    first_prompt_tokens: first ? (first.prompt_n ?? 0) + (first.cache_n ?? 0) : 0,
    // Cached tokens on the run's very first request: 0 when the run really started cold.
    first_cached_tokens: trace[0]?.cache_n ?? 0,
    max_prompt_tokens: Math.max(0, ...trace.map((t) => (t.prompt_n ?? 0) + (t.cache_n ?? 0))),
    tool_output_chars: trace.flatMap((t) => t.tool_results ?? []).reduce((n, r) => n + r.chars, 0),
    ...tools,
    server_timings: trace.length > 0 && trace.every((t) => t.timings),
    http_errors: trace.filter((t) => t.status !== 200).length,
  }
}

// shiftcode and opencode with --format json report each tool call's status, and Code Mode's
// `execute` lists the calls it made inside, so these counts are exact.
function opencodeTools(stdout) {
  const calls = stdout
    .split("\n")
    .flatMap((line) => {
      if (!line.startsWith("{")) return []
      try {
        return [JSON.parse(line)]
      } catch {
        return []
      }
    })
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

function startProxy(port, logPath) {
  const child = spawn(
    process.execPath,
    [path.join(here, "..", "trace-proxy.mjs"), String(port), args.target, logPath],
    {
      stdio: ["ignore", "pipe", "inherit"],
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
    child.stdout.on("data", (c) => stdout.push(c))
    child.stderr.on("data", (c) => stderr.push(c))
    const timer = setTimeout(() => {
      timedOut = true
      kill(child, "SIGTERM")
      setTimeout(() => kill(child, "SIGKILL"), 5000).unref()
    }, options.timeout)
    const finish = (code) => {
      clearTimeout(timer)
      resolve({ code, timedOut, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() })
    }
    child.on("error", (e) => {
      stderr.push(Buffer.from(String(e)))
      finish(-1)
    })
    child.on("close", finish)
  })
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
  const out = { harness: [], vars: [], runs: 3, timeout: 900, target: "http://127.0.0.1:8080" }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    const value = () => argv[++i] ?? fail(`${flag} needs a value`)
    if (flag === "--harness") out.harness.push(value())
    else if (flag === "--var") out.vars.push(value().split(/=(.*)/s).slice(0, 2))
    else if (flag === "--target") out.target = value().replace(/\/+(v1\/?)?$/, "")
    else if (flag === "--runs") out.runs = Number(value())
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
  if (out.warm && out.restartCmd) fail("--warm and --restart-cmd contradict each other.")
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
