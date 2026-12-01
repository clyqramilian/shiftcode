export * as ClaudeCodeTool from "./claude-code.js"

// shiftcode: drive the user's installed Claude Code CLI as a headless worker. It runs `claude -p` with
// the user's own installation and login, and never reads or forwards Claude credentials itself.
import { spawn, type ChildProcess } from "node:child_process"
import path from "node:path"
import type { Context } from "@opencode/plugin/effect/plugin"
import { ToolFailure } from "@opencode/ai/effect"
import { Effect, Schema } from "effect"
import { Egress } from "../../egress.js"
import { Permission } from "../../permission.js"
import { which } from "../../util/which.js"

export const name = "claude_code"
/** The `claude` command this tool runs. */
export const binary = () => process.env.SHIFTCODE_CLAUDE_BIN ?? "claude"
/** Whether that command is installed, so a run can start at all. */
export const installed = () => which(binary()) !== null
export const DEFAULT_TIMEOUT_SECONDS = 600
export const MAX_TIMEOUT_SECONDS = 3600
const MAX_OUTPUT_CHARS = 30_000

export const description = [
  "Run a task in Claude Code (the user's installed `claude` CLI) and return its final answer and session ID.",
  "action `run` starts a session, or continues one when you pass its sessionID. `list` shows this session's Claude Code",
  "sessions; `stop` ends a running one. Claude Code starts with no context: describe the task fully. It runs until it",
  "finishes or times out; in `default` permission mode it cannot use tools that need approval.",
].join(" ")

const Timeout = Schema.Finite.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(MAX_TIMEOUT_SECONDS))

export const Input = Schema.Struct({
  action: Schema.Literals(["run", "list", "stop"]),
  prompt: Schema.optionalKey(Schema.String).annotate({ description: "Task or follow-up (run)" }),
  sessionID: Schema.optionalKey(Schema.String).annotate({ description: "Claude Code session to continue or stop" }),
  directory: Schema.optionalKey(Schema.String).annotate({ description: "Working directory (default: current)" }),
  permissionMode: Schema.optionalKey(Schema.Literals(["default", "acceptEdits", "plan"])).annotate({
    description: "Claude Code permission mode (default: default)",
  }),
  model: Schema.optionalKey(Schema.String).annotate({ description: "Claude Code model alias, e.g. sonnet" }),
  timeout: Schema.optionalKey(Timeout).annotate({ description: `Seconds (default ${DEFAULT_TIMEOUT_SECONDS})` }),
})

const Output = Schema.String

type Record = {
  readonly id: string
  readonly directory: string
  status: "running" | "done" | "failed" | "stopped"
  summary: string
  cost?: number
}

/** The claude arguments for one headless turn. */
export function args(input: { prompt: string; sessionID?: string; permissionMode?: string; model?: string }) {
  return [
    "-p",
    input.prompt,
    "--output-format",
    "json",
    ...(input.sessionID ? ["--resume", input.sessionID] : []),
    ...(input.permissionMode ? ["--permission-mode", input.permissionMode] : []),
    ...(input.model ? ["--model", input.model] : []),
  ]
}

/** Reads the final `--output-format json` result. */
export function parseResult(stdout: string) {
  const line = stdout.trim().split("\n").findLast((item) => item.trim().startsWith("{"))
  if (!line) return undefined
  const json = JSON.parse(line) as {
    result?: string
    session_id?: string
    is_error?: boolean
    total_cost_usd?: number
    num_turns?: number
  }
  return {
    result: json.result ?? "",
    sessionID: json.session_id,
    isError: json.is_error === true,
    cost: json.total_cost_usd,
    turns: json.num_turns,
  }
}

const clip = (text: string) =>
  text.length <= MAX_OUTPUT_CHARS ? text : `${text.slice(0, MAX_OUTPUT_CHARS)}\n… (${text.length - MAX_OUTPUT_CHARS} more characters)`

export const Plugin = {
  id: "shiftcode.tool.claude-code",
  effect: Effect.fn("ClaudeCodeTool.Plugin")(function* (ctx: Context) {
    const permission = yield* Permission.Service
    const egress = yield* Egress.Service
    // Per shiftcode session: the Claude Code sessions it started, and the processes still running.
    const sessions = new Map<string, Map<string, Record>>()
    const running = new Map<string, ChildProcess>()
    const recordsOf = (sessionID: string) => {
      const existing = sessions.get(sessionID)
      if (existing) return existing
      const created = new Map<string, Record>()
      sessions.set(sessionID, created)
      return created
    }

    const run = (input: typeof Input.Type, owner: string, directory: string) =>
      Effect.callback<string, Error>((resume, signal) => {
        const child = spawn(binary(), args({ ...input, prompt: input.prompt! }), {
          cwd: directory,
          stdio: ["ignore", "pipe", "pipe"],
          env: process.env,
        })
        const key = input.sessionID ?? `pending-${child.pid}`
        running.set(key, child)
        let stdout = ""
        let stderr = ""
        child.stdout?.on("data", (chunk) => (stdout += chunk))
        child.stderr?.on("data", (chunk) => (stderr += chunk))
        const timer = setTimeout(() => child.kill("SIGTERM"), (input.timeout ?? DEFAULT_TIMEOUT_SECONDS) * 1000)
        const onAbort = () => child.kill("SIGTERM")
        signal.addEventListener("abort", onAbort)
        child.on("error", (error) => {
          clearTimeout(timer)
          running.delete(key)
          resume(
            Effect.fail(
              (error as NodeJS.ErrnoException).code === "ENOENT"
                ? new Error("Claude Code is not installed: no `claude` command on PATH")
                : error,
            ),
          )
        })
        child.on("close", (code, killed) => {
          clearTimeout(timer)
          signal.removeEventListener("abort", onAbort)
          running.delete(key)
          const parsed = (() => {
            try {
              return parseResult(stdout)
            } catch {
              return undefined
            }
          })()
          const records = recordsOf(owner)
          if (!parsed?.sessionID) {
            const reason = killed ? `stopped (${killed})` : `exited with code ${code}`
            return resume(Effect.fail(new Error(`Claude Code ${reason}: ${(stderr || stdout).trim().slice(-2000)}`)))
          }
          records.set(parsed.sessionID, {
            id: parsed.sessionID,
            directory,
            status: parsed.isError ? "failed" : "done",
            summary: parsed.result.split("\n")[0]?.slice(0, 120) ?? "",
            cost: parsed.cost,
          })
          const header = [
            `sessionID: ${parsed.sessionID}`,
            parsed.turns === undefined ? undefined : `turns: ${parsed.turns}`,
            // Claude Code reports what the run would cost at API prices, also on a subscription, which bills nothing.
            parsed.cost === undefined ? undefined : `est. API cost: $${parsed.cost.toFixed(4)}`,
            parsed.isError ? "status: error" : undefined,
          ]
            .filter(Boolean)
            .join(" · ")
          resume(Effect.succeed(`${header}\n\n${clip(parsed.result)}`))
        })
      })

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          options: { codemode: false },
          description,
          input: Input,
          output: Output,
          execute: (input, context) =>
            Effect.gen(function* () {
              const records = recordsOf(context.sessionID)
              if (input.action === "list") {
                const lines = [...records.values()].map(
                  (item) =>
                    `- ${item.id} [${running.has(item.id) ? "running" : item.status}] ${item.directory}: ${item.summary}`,
                )
                const output = lines.length ? lines.join("\n") : "No Claude Code sessions yet."
                return { output, content: output }
              }
              if (input.action === "stop") {
                const child = input.sessionID ? running.get(input.sessionID) : undefined
                if (!child) return yield* Effect.fail(new Error(`No running Claude Code session ${input.sessionID}`))
                child.kill("SIGTERM")
                const record = records.get(input.sessionID!)
                if (record) record.status = "stopped"
                const output = `Stopped ${input.sessionID}.`
                return { output, content: output }
              }
              if (!input.prompt?.trim()) return yield* Effect.fail(new Error("run needs a prompt"))
              const directory = path.resolve(ctx.location.directory, input.directory ?? ".")
              yield* permission.assert({
                action: name,
                resources: [directory],
                metadata: input,
                ...Permission.invocation(context),
              })
              // shiftcode: Claude Code sends the task, and any files it reads, to Anthropic or ANTHROPIC_BASE_URL.
              yield* egress.record({
                sessionID: context.sessionID,
                destination: process.env.ANTHROPIC_BASE_URL || "api.anthropic.com",
                purpose: "claude_code",
                detail: "task, plus the files Claude Code reads",
                tokens: Egress.estimateTokens(input.prompt),
              })
              const output = yield* run(input, context.sessionID, directory)
              return { output, content: output }
            }).pipe(Effect.mapError((error) => new ToolFailure({ message: "Claude Code failed", error }))),
        }),
      )
      .pipe(Effect.orDie)
  }),
}
