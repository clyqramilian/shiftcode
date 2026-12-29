export * as SessionStuck from "./stuck.js"

// shiftcode: notice a model going in circles. A loop of the same failing test or the same missed edit
// costs a local model minutes per round. Detection is a pure function of the current
// turn's history, so it survives restarts: each note it leaves (a synthetic message whose metadata `source` is
// "stuck") marks where the next count starts.

import type { SessionMessage } from "./message.js"

export interface Thresholds {
  /** The same tool call with the same arguments and the same result, with no file changed in between. */
  readonly repeat: number
  /** Edits of one file whose oldString did not match, with no successful edit of it in between. */
  readonly edit_misses: number
  /** The same shell command failing with the same output, counting only its own runs. */
  readonly command_failures: number
  /** Steps in a row that change no file and get nothing done elsewhere, with at least 3 failures and 1 per 4 steps. */
  readonly idle_steps: number
}

export const DEFAULTS: Thresholds = { repeat: 3, edit_misses: 3, command_failures: 3, idle_steps: 12 }

export type Kind = "command_failure" | "edit_miss" | "repeat" | "idle"

export interface Signal {
  readonly kind: Kind
  readonly count: number
  /** What repeats: the command, the file, or the tool. */
  readonly subject: string
  /** One line for the user, such as "`bun test` failed 3 times in a row with the same output". */
  readonly summary: string
}

/** A first signal nudges the model. One after a nudge, at half the thresholds, tells it to stop and report. */
export interface Verdict {
  readonly level: Mark
  readonly signal: Signal
}

/** What a note told the model. */
export type Mark = "nudge" | "stop"

export const SOURCE = "stuck"

export const metadata = (mark: Mark) => ({ source: SOURCE, stuck: mark })

export function detect(messages: ReadonlyArray<SessionMessage.Info>, thresholds: Thresholds = DEFAULTS) {
  const turn = currentTurn(messages)
  const markIndex = turn.findLastIndex((message) => markOf(message) !== undefined)
  const nudged = markIndex >= 0 && markOf(turn[markIndex]) === "nudge"
  const steps = turn
    .slice(markIndex + 1)
    .filter((message): message is SessionMessage.Assistant => message.type === "assistant")
  const limits = nudged ? halve(thresholds) : thresholds
  const calls = steps.flatMap(callsOf)
  const signal =
    commandFailure(calls, limits.command_failures) ??
    editMiss(calls, limits.edit_misses) ??
    repeat(steps, limits.repeat) ??
    idle(steps, limits.idle_steps)
  if (!signal) return undefined
  return { level: nudged ? "stop" : "nudge", signal } satisfies Verdict
}

/** The model-facing note for a first signal. */
export function nudge(signal: Signal) {
  if (signal.kind === "command_failure")
    return `You've run \`${signal.subject}\` ${signal.count} times with the same failure. Running it again will not change the result. Step back: re-read the error, state a hypothesis about its cause, then change your approach before you run it again.`
  if (signal.kind === "edit_miss")
    return `Your edits to ${signal.subject} have failed ${signal.count} times because oldString did not match the file. Read the lines you want to change again and copy oldString exactly from that output, or rewrite the file with write.`
  if (signal.kind === "repeat")
    return `You've called ${signal.subject} with the same arguments ${signal.count} times and got the same result each time. Don't repeat it: use what it returned, or try something different.`
  return `You've run tools for ${signal.count} steps without changing any file, and some keep failing. Stop and state what you have learned and the concrete change you will make next, or ask the user.`
}

/** The note for a signal that comes back after the nudge. */
export function stop(signal: Signal) {
  return `You are still stuck (${signal.summary}). Stop now: without calling more tools, reply with a short report of the goal, what you tried and the current error, and ask the user how to proceed.`
}

// Built from a string because the escape character is a control character, which lint rejects in a regex literal.
const ANSI_COLOR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g")

/** Output with timing, timestamps, addresses and colors removed, so reruns of the same failure compare equal. */
export function normalize(text: string) {
  return text
    .replace(ANSI_COLOR, "")
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?/g, "<time>")
    .replace(/\b\d+(\.\d+)?\s?(ns|µs|us|ms|s|sec|secs|seconds)\b/g, "<duration>")
    .replace(/\b0x[0-9a-f]+\b/gi, "<address>")
    .replace(/\s+/g, " ")
    .trim()
}

interface Call {
  readonly name: string
  /** Name, arguments and normalized result: equal for a call repeated with the same outcome. */
  readonly key: string
  readonly command?: string
  readonly text: string
  readonly output: string
  readonly failed: boolean
  /** Failed in a way that says something is wrong, unlike a search with no match or a file that isn't there. */
  readonly trouble: boolean
  readonly editMiss: boolean
  /** Files a successful call changed. */
  readonly changed: ReadonlyArray<string>
  /** Files the call named. */
  readonly paths: ReadonlyArray<string>
  readonly line: string
}

const FILE_TOOLS = new Set(["read", "edit", "write"])
const CHANGE_TOOLS = new Set(["edit", "write", "patch"])
/** Tools that only look something up, so a failure means it isn't there. */
const LOOKUPS = new Set(["read", "grep", "glob"])
/** Built-in tools whose success changes nothing outside the conversation, or doesn't say whether it did. */
const LOCAL = new Set([...LOOKUPS, "shell", "execute", "skill", "todowrite", "websearch"])
/** Tools that wait for work running elsewhere, such as `t3-code_task_status`. The same answer again means "not yet". */
const WAITS = /(^|_)(status|wait|poll)$/
/** A shell command that only waits, such as `sleep 15; echo waited`. */
const SLEEP = /^sleep [\d.]+[smh]?(\s*(;|&&)\s*echo\b[^;&|<>$`]*)?$/
// Answers from the user are not a loop the model is in.
const IGNORED = new Set(["question"])
// Interrupted calls, and calls cut off by the output limit, which the runner already handles.
const SETTLED = new Set(["aborted", "tool.input-incomplete", "tool.result-missing"])

/** Everything after the latest user message: what the model did on its own since the user last spoke. */
function currentTurn(messages: ReadonlyArray<SessionMessage.Info>) {
  return messages.slice(messages.findLastIndex((message) => message.type === "user") + 1)
}

function markOf(message: SessionMessage.Info): Mark | undefined {
  if (message.type !== "synthetic" || message.metadata?.source !== SOURCE) return undefined
  const mark = message.metadata.stuck
  return mark === "nudge" || mark === "stop" ? mark : undefined
}

function halve(thresholds: Thresholds): Thresholds {
  return {
    repeat: Math.ceil(thresholds.repeat / 2),
    edit_misses: Math.ceil(thresholds.edit_misses / 2),
    command_failures: Math.ceil(thresholds.command_failures / 2),
    idle_steps: Math.ceil(thresholds.idle_steps / 2),
  }
}

function callsOf(message: SessionMessage.Assistant): Call[] {
  return message.content.flatMap((part) => {
    if (part.type !== "tool" || IGNORED.has(part.name)) return []
    if (part.state.status !== "completed" && part.state.status !== "error") return []
    // Hosted tools run at the provider, and these errors settle calls the model never finished or the user stopped.
    if (part.executed === true || (part.state.status === "error" && SETTLED.has(part.state.error.type))) return []
    const state = part.state
    const input = state.input
    const content = (state.content ?? []).flatMap((item) => (item.type === "text" ? [item.text] : []))
    const text = [...(state.status === "error" ? [state.error.message] : []), ...content].join("\n")
    const exit = state.metadata?.exit
    const failed = state.status === "error" || (part.name === "shell" && typeof exit === "number" && exit !== 0)
    const command = part.name === "shell" && typeof input.command === "string" ? input.command.trim() : undefined
    const paths = pathsOf(part.name, input)
    const output = normalize(text)
    return [
      {
        name: part.name,
        key: [part.name, stable(input), failed, output].join("\u0000"),
        command,
        text,
        output,
        failed,
        trouble: failed && !LOOKUPS.has(part.name) && !(exit === 1 && command !== undefined && noMatch(command)),
        editMiss:
          failed &&
          ((part.name === "edit" && text.includes("oldString")) ||
            (part.name === "patch" && text.includes("patch verification failed"))),
        changed: !failed && CHANGE_TOOLS.has(part.name) ? paths : [],
        paths,
        line: describe(part.name, input, command, paths, failed ? firstLine(text) : undefined, exit),
      },
    ]
  })
}

function pathsOf(name: string, input: Record<string, unknown>) {
  if (FILE_TOOLS.has(name) && typeof input.path === "string") return [input.path]
  if (name === "patch" && typeof input.patchText === "string")
    return [...input.patchText.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)].map((match) => match[1].trim())
  return []
}

function describe(
  name: string,
  input: Record<string, unknown>,
  command: string | undefined,
  paths: ReadonlyArray<string>,
  error: string | undefined,
  exit: unknown,
) {
  const subject =
    command !== undefined ? `\`${clip(oneLine(command), 120)}\`` : paths.join(", ") || clip(stable(input), 120)
  const outcome = error === undefined ? "ok" : typeof exit === "number" ? `exit ${exit}` : `failed: ${clip(error, 160)}`
  return `${name} ${subject} → ${outcome}`
}

function commandFailure(calls: ReadonlyArray<Call>, limit: number): Signal | undefined {
  const commands = [...new Set(calls.flatMap((call) => (call.command === undefined ? [] : [call.command])))]
  return commands
    .map((command) => {
      const runs = calls.filter((call) => call.command === command)
      const last = runs.at(-1)!
      const streak = runs.toReversed().findIndex((run) => !run.failed || run.output !== last.output)
      return { command, count: last.failed ? (streak === -1 ? runs.length : streak) : 0 }
    })
    .filter((item) => item.count >= limit)
    .map((item) => {
      const subject = clip(oneLine(item.command), 120)
      return {
        kind: "command_failure" as const,
        count: item.count,
        subject,
        summary: `\`${subject}\` failed ${item.count} times in a row with the same output`,
      }
    })
    .at(0)
}

function editMiss(calls: ReadonlyArray<Call>, limit: number): Signal | undefined {
  const misses = calls.reduce((counts, call) => {
    call.changed.forEach((path) => counts.delete(path))
    if (call.editMiss) call.paths.forEach((path) => counts.set(path, (counts.get(path) ?? 0) + 1))
    return counts
  }, new Map<string, number>())
  const worst = [...misses].filter((entry) => entry[1] >= limit).sort((a, b) => b[1] - a[1])[0]
  if (!worst) return undefined
  return {
    kind: "edit_miss",
    count: worst[1],
    subject: worst[0],
    summary: `edits to ${worst[0]} failed ${worst[1]} times: oldString did not match the file`,
  }
}

/** Repeats since the last file change: running the same check again after changing a file is how work proceeds. */
function repeat(steps: ReadonlyArray<SessionMessage.Assistant>, limit: number): Signal | undefined {
  const calls = steps.slice(steps.findLastIndex(changesFiles) + 1).flatMap(callsOf)
  const counts = calls
    .filter((call) => call.failed || !(WAITS.test(call.name) || SLEEP.test(call.command ?? "")))
    .reduce((map, call) => map.set(call.key, (map.get(call.key) ?? 0) + 1), new Map<string, number>())
  const call = calls.findLast((item) => (counts.get(item.key) ?? 0) >= limit)
  if (!call) return undefined
  const count = counts.get(call.key)!
  const subject =
    call.command !== undefined ? `shell \`${clip(oneLine(call.command), 120)}\`` : call.line.split(" → ")[0]
  return {
    kind: "repeat",
    count,
    subject,
    summary: `${subject} ran ${count} times with the same arguments and the same result`,
  }
}

function idle(steps: ReadonlyArray<SessionMessage.Assistant>, limit: number): Signal | undefined {
  const stretch = steps.toReversed().map((step) => ({ step, calls: callsOf(step) }))
  const end = stretch.findIndex(
    (item) => item.calls.length === 0 || changesFiles(item.step) || item.calls.some(worksElsewhere),
  )
  const idleSteps = end === -1 ? stretch : stretch.slice(0, end)
  const failures = idleSteps.flatMap((item) => item.calls).filter((call) => call.trouble).length
  // A long investigation meets a few failures on the way; a model that flails keeps meeting them.
  if (idleSteps.length < limit || failures < Math.max(3, idleSteps.length / 4)) return undefined
  return {
    kind: "idle",
    count: idleSteps.length,
    subject: "tools",
    summary: `${idleSteps.length} steps ran tools without changing a file, with ${failures} failures`,
  }
}

/** Work that leaves no local file change: a call that delegates, or that an MCP server or plugin carried out. */
const worksElsewhere = (call: Call) => !call.failed && !LOCAL.has(call.name)

function changesFiles(step: SessionMessage.Assistant) {
  return (step.snapshot?.files?.length ?? 0) > 0 || callsOf(step).some((call) => call.changed.length > 0)
}

/** Whether the command's exit code 1 is an answer, as "no match" is from grep, and not an error. */
function noMatch(command: string) {
  const last = command
    .replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "''")
    .split(/\|\|?|&&|[;\n]/)
    .at(-1)
  return /^\s*(rg|[ef]?grep|git (grep|diff)|diff|cmp|test|\[|which|command -v)(\s|$)/.test(last ?? "")
}

/** JSON with sorted keys, so the same arguments in a different order compare equal. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`)
      .join(",")}}`
  return JSON.stringify(value) ?? "null"
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim()

const firstLine = (text: string) => text.trim().split("\n")[0] ?? ""

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`)
