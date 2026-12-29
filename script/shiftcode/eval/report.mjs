#!/usr/bin/env node
// Summarizes eval results as Markdown, and compares two harness configs.
//
//   node script/shiftcode/eval/report.mjs <results-dir|results.jsonl>... [--compare A B] [--json]
//
// Several inputs are merged, so runs made at different times can be compared. With exactly two
// configs in the results, or with --compare, it adds an A/B section. --json prints the summary as JSON.
import fs from "node:fs"
import path from "node:path"

// Metrics summed over a suite run; lower is better for all of them.
const METRICS = [
  ["wall_s", "Wall time (s)"],
  ["prefill_s", "Prompt processing (s)"],
  ["prompt_tokens", "Prompt tokens processed"],
  ["cached_tokens", "Prompt tokens cached"],
  ["gen_s", "Generation (s)"],
  ["gen_tokens", "Tokens generated"],
  ["reasoning_tokens", "of which reasoning"],
  ["requests", "Requests (turns)"],
  ["tool_calls", "Tool calls"],
  ["tool_output_chars", "Tool output (chars)"],
  ["tool_errors", "Failed tool calls"],
  ["edit_misses", "Edit misses"],
]

// Runs on a warm server are a different config: they never mix with cold ones. Results from before
// cold starts existed have no `cache` and were warm. `provider`: a hosted model whose cache no run can reset.
const config = (r) => (r.cache === "cold" || r.cache === "provider" ? r.harness : `${r.harness} (warm)`)

// What a run could not measure is absent from its result, and absent here, instead of counting as zero. Results from a
// server without timings carry zeros for its seconds, so those count only when the server reported them.
const measured = (key) => (r) =>
  r[key] !== undefined && (!["prefill_s", "gen_s"].includes(key) || (r.server_timings ?? true))

export function summarize(results) {
  const labels = [...new Set(results.map(config))]
  return Object.fromEntries(
    labels.map((label) => {
      const mine = results.filter((r) => config(r) === label)
      const tasks = [...new Set(mine.map((r) => r.task))].sort()
      const runs = [...new Set(mine.map((r) => r.run))].sort((a, b) => a - b)
      // One suite run is the sum over tasks for a run number; a run number missing a task is left
      // out, so the totals stay comparable.
      const complete = runs.filter((run) => tasks.every((task) => mine.some((r) => r.task === task && r.run === run)))
      const suite = Object.fromEntries(
        METRICS.map(([key]) => {
          if (!mine.every(measured(key))) return [key, undefined]
          const totals = complete.map((run) =>
            total(
              mine.filter((r) => r.run === run),
              key,
            ),
          )
          return [key, spread(totals)]
        }),
      )
      const cached = total(mine, "cached_tokens")
      return [
        label,
        {
          runs: mine.length,
          suite_runs: complete.length,
          passed: mine.filter((r) => r.pass).length,
          pass_rate: mine.filter((r) => r.pass).length / mine.length,
          cache_ratio: cached / (cached + total(mine, "prompt_tokens") || 1),
          server_timings: mine.every((r) => r.server_timings),
          timed_out: mine.filter((r) => r.timed_out).length,
          cache: mine[0].cache ?? "warm",
          first_prompt: median(mine.map((r) => r.first_prompt_tokens)),
          ttft_first: medianOf(mine, (r) => (r.ttft_first_ms === undefined ? [] : [r.ttft_first_ms])),
          ttft_later: medianOf(mine, (r) => (r.ttft_ms ?? []).slice(1)),
          peak_rss: medianOf(mine, (r) => (r.harness_peak_rss_mb ? [r.harness_peak_rss_mb] : [])),
          cold_but_cached: mine.filter((r) => r.cache === "cold" && r.first_cached_tokens > 0).length,
          suite,
          tasks: Object.fromEntries(
            tasks.map((task) => {
              const rs = mine.filter((r) => r.task === task)
              return [
                task,
                {
                  runs: rs.length,
                  passed: rs.filter((r) => r.pass).length,
                  ...Object.fromEntries(
                    METRICS.map(([key]) => [
                      key,
                      rs.every(measured(key)) ? median(rs.map((r) => r[key] ?? 0)) : undefined,
                    ]),
                  ),
                },
              ]
            }),
          ),
        },
      ]
    }),
  )
}

export function report(results, compare) {
  const summary = summarize(results)
  const labels = Object.keys(summary)
  const lines = ["# shiftcode eval", ""]
  lines.push(
    `${results.length} runs. Suite values are per suite run (all tasks once): median, with min–max over ${Math.max(...labels.map((l) => summary[l].suite_runs))} suite runs.`,
    "",
  )
  lines.push(`| | ${labels.join(" | ")} |`, `|---|${labels.map(() => "---:").join("|")}|`)
  lines.push(
    `| Passed | ${labels.map((l) => `${summary[l].passed}/${summary[l].runs} (${pct(summary[l].pass_rate)})`).join(" | ")} |`,
  )
  for (const [key, name] of METRICS)
    lines.push(`| ${name} | ${labels.map((l) => fmtSpread(summary[l].suite[key])).join(" | ")} |`)
  lines.push(`| Cache hit rate | ${labels.map((l) => pct(summary[l].cache_ratio)).join(" | ")} |`)
  lines.push(`| Timed out | ${labels.map((l) => summary[l].timed_out).join(" | ")} |`)
  for (const [key, name, unit] of [
    ["first_prompt", "First request, median (tokens)", 1],
    ["ttft_first", "Time to first token, first request, median (s)", 1000],
    ["ttft_later", "Time to first token, later requests, median (s)", 1000],
    ["peak_rss", "Harness peak memory, median (MB)", 1],
  ])
    lines.push(
      `| ${name} | ${labels.map((l) => (summary[l][key] === undefined ? NOT_MEASURED : num(summary[l][key] / unit))).join(" | ")} |`,
    )
  lines.push(
    `| Cache at start | ${labels.map((l) => (summary[l].cache === "provider" ? "provider-managed" : summary[l].cache)).join(" | ")} |`,
  )
  const leaky = labels.filter((l) => summary[l].cold_but_cached)
  if (leaky.length)
    lines.push(
      "",
      `Some cold runs started with cached tokens (${leaky.map((l) => `${l}: ${summary[l].cold_but_cached}`).join(", ")}): the server kept prompt state after the reset. Use --reset restart for a fully cold start.`,
    )
  for (const label of labels) {
    lines.push("", `## ${label} by task`, "", "Medians per task.", "")
    lines.push(
      "| Task | Passed | Wall s | Prefill s | Prompt tokens | Cached | Generated | Requests | Tool errors | Edit misses |",
    )
    lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
    for (const [task, t] of Object.entries(summary[label].tasks))
      lines.push(
        `| ${task} | ${t.passed}/${t.runs} | ${num(t.wall_s)} | ${num(t.prefill_s)} | ${num(t.prompt_tokens)} | ${num(t.cached_tokens)} | ${num(t.gen_tokens)} | ${num(t.requests)} | ${num(t.tool_errors)} | ${num(t.edit_misses)} |`,
      )
  }

  const pair = compare ?? (labels.length === 2 ? labels : undefined)
  if (pair) lines.push("", ...ab(summary, pair[0], pair[1]))
  return lines.join("\n") + "\n"
}

function ab(summary, a, b) {
  const A = summary[a]
  const B = summary[b]
  if (!A || !B)
    throw new Error(`Cannot compare ${a} and ${b}: configs in the results are ${Object.keys(summary).join(", ")}`)
  const lines = [`## ${b} vs ${a}`, ""]
  lines.push(`Pass rate ${pct(A.pass_rate)} → ${pct(B.pass_rate)} (${A.passed}/${A.runs} → ${B.passed}/${B.runs}).`, "")
  lines.push(
    "A change is *beyond spread* when each config's median lies outside the other's min–max; otherwise it is within run-to-run noise.",
    "",
  )
  lines.push(`| Suite metric | ${a} | ${b} | Change | |`, "|---|---:|---:|---:|---|")
  for (const [key, name] of METRICS) {
    const x = A.suite[key]
    const y = B.suite[key]
    if (!x || !y) continue
    const beyond = (y.median < x.min || y.median > x.max) && (x.median < y.min || x.median > y.max)
    const verdict =
      x.values.length < 2 || y.values.length < 2 ? "one run: no spread" : beyond ? "beyond spread" : "within spread"
    lines.push(`| ${name} | ${num(x.median)} | ${num(y.median)} | ${change(x.median, y.median)} | ${verdict} |`)
  }

  const tasks = Object.keys(A.tasks).filter((t) => B.tasks[t])
  lines.push("", `| Task | Passed ${a} → ${b} | Requests ${a} → ${b} | Wall s ${a} → ${b} |`, "|---|---:|---:|---:|")
  for (const t of tasks) {
    const x = A.tasks[t]
    const y = B.tasks[t]
    lines.push(
      `| ${t} | ${x.passed}/${x.runs} → ${y.passed}/${y.runs} | ${num(x.requests)} → ${num(y.requests)} (${change(x.requests, y.requests)}) | ${num(x.wall_s)} → ${num(y.wall_s)} (${change(x.wall_s, y.wall_s)}) |`,
    )
  }
  const better = (key) => tasks.filter((t) => B.tasks[t][key] < A.tasks[t][key]).length
  const worse = (key) => tasks.filter((t) => B.tasks[t][key] > A.tasks[t][key]).length
  lines.push(
    "",
    `${b} needed fewer requests on ${better("requests")} of ${tasks.length} tasks (more on ${worse("requests")}), and lower median wall time on ${better("wall_s")} (higher on ${worse("wall_s")}).`,
  )
  return lines
}

const total = (rs, key) => rs.reduce((n, r) => n + (r[key] ?? 0), 0)

function median(values) {
  if (!values.length) return 0
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

function medianOf(results, pick) {
  const values = results.flatMap(pick)
  return values.length ? median(values) : undefined
}

function spread(values) {
  if (!values.length) return undefined
  return { median: median(values), min: Math.min(...values), max: Math.max(...values), values }
}

const NOT_MEASURED = "not measured"
const num = (n) =>
  n === undefined ? "–" : n >= 100 ? Math.round(n).toLocaleString("en-US") : String(Math.round(n * 10) / 10)
const pct = (x) => `${Math.round(x * 100)}%`
const fmtSpread = (s) =>
  s ? (s.min === s.max ? num(s.median) : `${num(s.median)} (${num(s.min)}–${num(s.max)})`) : NOT_MEASURED

function change(from, to) {
  if (from === to) return "0%"
  if (!from) return "new"
  const d = ((to - from) / from) * 100
  return `${d > 0 ? "+" : ""}${Math.round(d)}%`
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const argv = process.argv.slice(2)
  const at = argv.indexOf("--compare")
  const compare = at >= 0 ? argv.splice(at, 3).slice(1) : undefined
  const json = argv.includes("--json")
  const inputs = argv.filter((a) => a !== "--json")
  if (!inputs.length) {
    console.error("usage: report.mjs <results-dir|results.jsonl>... [--compare A B] [--json]")
    process.exit(2)
  }
  const results = inputs.flatMap((input) => {
    const file = fs.statSync(input).isDirectory() ? path.join(input, "results.jsonl") : input
    return fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  })
  process.stdout.write(json ? JSON.stringify(summarize(results), null, 2) + "\n" : report(results, compare))
}
