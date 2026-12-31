export * as ShiftCodePlugin from "./shiftcode.js"

// shiftcode: the fork's agent behavior, kept in one file of built-in plugins so upstream merges stay small. Every
// plugin does nothing outside ShiftCode builds, and each can be turned off by ID like any other built-in plugin.

import { define } from "@opencode/plugin/effect/plugin"
import type { SessionContext } from "@opencode/plugin/effect/session"
import type { Tool } from "@opencode/schema/tool"
import { LocalServer } from "@opencode/util/local-server"
import { isRecord } from "@opencode/util/record"
import { Effect, Option, Schema } from "effect"
import { Agent } from "../agent.js"
import { App } from "../app.js"
import { CodeModeTool } from "../codemode/tool.js"
import { Config } from "../config.js"
import { ConfigEntryObserver } from "../config/plugin/entry-observer.js"
import { Instructions } from "../instructions/index.js"
import { Permission } from "../permission.js"
import { Provider } from "../provider.js"
import { SessionCompaction } from "../session/compaction.js"
import { SessionStuck } from "../session/stuck.js"
import { SessionTitle } from "../session/title.js"
import { ToolAlias } from "../tool/alias.js"
import { McpTool } from "../tool/mcp.js"
import { EditTool } from "../tool/plugin/edit.js"
import { GlobTool } from "../tool/plugin/glob.js"
import { GrepTool } from "../tool/plugin/grep.js"
import { ReadTool } from "../tool/plugin/read.js"
import { ShellTool } from "../tool/plugin/shell.js"
import { WriteTool } from "../tool/plugin/write.js"
import { normalizeContent } from "../tool/runtime.js"
import { Wildcard } from "../util/wildcard.js"
import type { PluginInternal } from "./internal.js"
import { ShiftCodeCore } from "./shiftcode-core.js"

export const coreID = ShiftCodeCore.id

/** Actions Core may use. `write` and `patch` ask for `edit`; their own names keep them visible. */
const CORE_ACTIONS = ["read", "edit", "write", "patch", "shell", "grep", "glob"]

const CORE_PROMPT = `You are ShiftCode, a coding agent working in the user's project. Do the task with your tools, check the result by running it, then reply with a short summary.

- Delegating a task, reaching another agent or machine, and using an online service each need a tool made for it, or a command the user named. If you have neither, your first reply says which tool is missing, with no tool calls. Don't search for another way in or for credentials.
- Take as few steps as you can. One shell command can list files, print the small ones and run the tests; use grep and read for large files. Make independent tool calls together in one response.
- Look at a file before you change it.
- Use edit for changes to existing files and write only for new files or full rewrites. An edit's result shows the changed lines, so don't read the file again to check it.
- When a call fails, read the error and change something before you try again.
- Do what was asked and no more, in the style of the surrounding code. Ask before you delete or overwrite work you don't recognize.
- \`<system-update>\` blocks and messages starting with \`<background-result>\` come from the harness, not the user. Follow system updates; never write either yourself.`

/** Core's wording for the tools it offers. Parameters keep upstream's schema; only listed descriptions change. */
const CORE_TOOLS: Record<string, { readonly description: string; readonly input: Record<string, string> }> = {
  read: {
    description:
      "Read a file (text, image or PDF) or list a directory. Text lines start with `<line>: `, which is not part of the file. Prefer one larger read over many small ones.",
    input: {
      path: "File or directory",
      offset: "First line, 1-based",
      limit: "Number of lines (default and maximum 2000)",
    },
  },
  edit: {
    description:
      "Replace exact text in a file. oldString must match the file exactly, indentation included, and occur once: add surrounding lines to make it unique, or set replaceAll. Leave out the `<line>: ` prefix. The result shows the changed lines.",
    input: {
      path: "File",
      oldString: "Exact text to replace",
      newString: "Replacement text",
      replaceAll: "Replace every occurrence (default false)",
    },
  },
  write: {
    description: "Create a file or replace all of its content. Parent directories are created.",
    input: { path: "File", content: "The whole content" },
  },
  grep: {
    description: "Search file contents with a ripgrep regex. Returns paths, line numbers and lines.",
    input: {
      pattern: "Regex",
      path: "File or directory (default: working directory)",
      include: 'File glob, such as "*.{ts,tsx}"',
      literal: "Match pattern as exact text",
      caseSensitive: "Default true",
      limit: "Maximum lines",
    },
  },
  glob: {
    description: "Find files by glob pattern.",
    input: {
      pattern: "Glob, such as src/**/*.ts",
      path: "Directory (default: working directory)",
      hidden: "Include hidden files",
      limit: "Maximum files",
    },
  },
  shell: {
    description:
      "Run a command in a fresh shell in the working directory and return its output. Long output keeps its start and end, and the full text is saved to a file. A command still running at its timeout moves to the background, and you are told when it ends.",
    input: {
      command: "Command",
      workdir: "Directory to run in, instead of cd",
      timeout: "Milliseconds (default 120000)",
      background: "Return at once, for servers and long jobs. Don't poll",
      persistent: "Keep running after you finish",
    },
  },
}

/** The Core agent: six file and shell tools, connected MCP tools and a short prompt. The default for new sessions. */
export const Core = define({
  id: "shiftcode.core",
  effect: Effect.fn("ShiftCodePlugin.Core")(function* (ctx) {
    if (!App.shiftcode(yield* App.Service)) return
    const mcp = yield* McpTool.Service
    yield* ctx.agent.transform((editor) => {
      editor.update(coreID, (item) => {
        item.name = Agent.Name.make("Core")
        item.description = "Lean coding agent with file, shell and MCP tools. Best for local models."
        item.mode = "primary"
        item.system = CORE_PROMPT
        // What Build may do with these tools, no more: upstream's own rules, such as asking for `.env`, stay last.
        item.permissions = [
          { action: "*", resource: "*", effect: "deny" },
          ...[
            ...CORE_ACTIONS,
            "external_directory",
            // Connecting a server is the user's choice of its tools, as it is for Build.
            ...mcp.registered().filter(ShiftCodeCore.carries).map(ShiftCodeCore.action),
          ].map((action) => ({ action, resource: "*", effect: "allow" as const })),
          ...item.permissions.filter((rule) => rule.action !== "*"),
        ]
      })
      // `default_agent` in config is applied later and wins.
      editor.default(coreID)
      const build = editor.get(Agent.defaultID)
      if (build) build.description = "The full agent, with Code Mode, subagents, skills and web tools."
    })
    // The same change on every request that repeats the conversation, so they share one cached prefix.
    const shorten = (event: SessionContext) =>
      Effect.gen(function* () {
        if (event.agent !== coreID) return
        const policy = Permission.Policy.fromRules((yield* ctx.agent.get({ agentID: coreID })).data.permissions)
        for (const [name, tool] of Object.entries(event.tools)) {
          const lean = CORE_TOOLS[name]
          if (lean) event.tools[name] = { description: lean.description, input: describe(tool.input, lean.input) }
          // Some tools, such as the worktree ones, ask for `edit` and would come along with it.
          if (Permission.Policy.isActionDenied(policy, name)) delete event.tools[name]
        }
        // A session that allows everything, as T3 Code's full-access mode does, brings back the instructions for tools
        // Core doesn't have, such as every skill's description.
        const names = new Set(mcp.registered().map(ShiftCodeCore.action))
        event.system = event.system.map((part) => withoutUnusable(part, event.tools, names))
      }).pipe(Effect.catch(() => Effect.void))
    yield* ctx.session.hook("context", shorten)
    yield* ctx.session.hook("compaction", shorten)
    yield* ctx.session.hook("generate", shorten)
  }),
} satisfies PluginInternal.InternalPlugin)

/**
 * Keeps top-level `permissions` from growing Core. A global `allow` says what agents may do, not that Core should carry
 * another built-in tool in every request, so for Core it covers the tools it already has and MCP tools. Ask and deny
 * rules always apply, and `agents.core.permissions` adds tools.
 */
export const CoreScope = define({
  id: "shiftcode.core.scope",
  effect: Effect.fn("ShiftCodePlugin.CoreScope")(function* (ctx) {
    if (!App.shiftcode(yield* App.Service)) return
    const mcp = yield* McpTool.Service
    const config = yield* Config.Service
    const loaded = yield* ConfigEntryObserver.observe(config, ctx.event, ctx.agent.reload())
    yield* ctx.agent.transform((editor) => {
      if (!editor.get(coreID)) return
      // Config's own agent plugin appends the global rules first and the agent's own after them.
      const own = loaded.entries.reduce(
        (total, entry) =>
          total + (entry.type === "document" ? (entry.info.agents?.[coreID]?.permissions?.length ?? 0) : 0),
        0,
      )
      editor.update(coreID, (core) => {
        const boundary = core.permissions.length - own
        core.permissions = core.permissions.flatMap((rule, index) => {
          if (index >= boundary || rule.effect !== "allow" || inCore(rule.action)) return [rule]
          // Spelled out by tool, since a pattern that matches MCP tools can match built-in ones too.
          const tools = mcp.registered()
          return (
            rule.action === "*"
              ? [...CORE_ACTIONS, ...tools.filter(ShiftCodeCore.carries).map(ShiftCodeCore.action)]
              : tools.map(ShiftCodeCore.action).filter((name) => Wildcard.match(name, rule.action))
          ).map((action) => ({ ...rule, action }))
        })
      })
    })
  }),
} satisfies PluginInternal.InternalPlugin)

/** Keeps auxiliary requests off the session's model, which on a local server share its slot with the session. */
export const Quiet = define({
  id: "shiftcode.quiet",
  effect: Effect.fn("ShiftCodePlugin.Quiet")(function* (ctx) {
    if (!App.shiftcode(yield* App.Service)) return
    const compaction = yield* SessionCompaction.Service
    // `compaction.background: true` in config is applied later and wins.
    yield* compaction.transform((editor) => editor.configure({ background: false }))
    // Names a session from its first message. A model writes titles only when one is configured for them
    // (`agents.title.model`), or when the user asks for a new title of a session that has one.
    yield* ctx.session.hook("title", (event) =>
      Effect.gen(function* () {
        if (event.result !== undefined) return
        const configured = (yield* ctx.agent.get({ agentID: Agent.ID.make("title") })).data.model
        if (configured && configured.providerID === event.model.providerID && configured.id === event.model.id) return
        const session = yield* ctx.session.get({ sessionID: event.sessionID })
        if (!SessionTitle.isUntitled(session)) return
        const messages = yield* ctx.session.context({ sessionID: event.sessionID })
        const first = messages.find((message) => message.type === "user")
        // An empty title keeps the fallback name, still without a model request.
        event.result = first?.type === "user" ? localTitle(first.text) : ""
      }).pipe(Effect.catch((error) => Effect.logWarning("failed to name session locally", { cause: error }))),
    )
  }),
} satisfies PluginInternal.InternalPlugin)

/** Tells a model that repeats a failing call to change its approach, and to stop and report if it goes on. */
export const Stuck = define({
  id: "shiftcode.stuck",
  effect: Effect.fn("ShiftCodePlugin.Stuck")(function* (ctx) {
    if (!App.shiftcode(yield* App.Service)) return
    yield* ctx.session.hook("experimental.step", (event) =>
      Effect.gen(function* () {
        if (event.first) return
        const verdict = SessionStuck.detect(yield* ctx.session.context({ sessionID: event.sessionID }))
        if (!verdict) return
        event.messages.push({
          text: verdict.level === "stop" ? SessionStuck.stop(verdict.signal) : SessionStuck.nudge(verdict.signal),
          description: `Stuck check: ${verdict.signal.summary}`,
          metadata: SessionStuck.metadata(verdict.level, verdict.signal),
        })
      }).pipe(Effect.catch((error) => Effect.logWarning("stuck check failed", { cause: error }))),
    )
  }),
} satisfies PluginInternal.InternalPlugin)

/** The most of an edit's diff the model gets back. */
const DIFF_LIMIT = 3_000

/** Accepts common tool and argument names from other harnesses, and answers an edit with the lines it changed. */
export const Tools = define({
  id: "shiftcode.tools",
  effect: Effect.fn("ShiftCodePlugin.Tools")(function* (ctx) {
    if (!App.shiftcode(yield* App.Service)) return
    yield* ctx.tool.hook("execute.before", (event) =>
      Effect.gen(function* () {
        const called = event.tool
        // A call the request has a tool for comes with it. The registry checks what the renamed call may reach.
        const tools = event.info ? [] : yield* ctx.tool.list()
        if (event.info === undefined) event.tool = registered(tools, called)
        // Only a built-in tool's arguments have aliases, so not those of an MCP tool that happens to be named `ls`, or
        // of a plugin's tool that replaces `shell`.
        const tool = event.info ?? tools.find((tool) => tool.id === event.tool)
        if (isRecord(event.input) && tool && isBuiltIn(event.tool, tool))
          event.input = ToolAlias.input(called, event.input)
      }),
    )
    yield* ctx.tool.hook("execute.after", (event) =>
      Effect.sync(() => {
        if (event.tool !== "edit" || event.codemode || event.status !== "completed") return
        const diff = changedLines(event.result.metadata?.files)
        if (diff === undefined) return
        event.result = {
          ...event.result,
          content: [...normalizeContent(event.result.content, event.result.output), { type: "text", text: diff }],
        }
      }),
    )
  }),
} satisfies PluginInternal.InternalPlugin)

const COMPATIBLE = new Set(["@opencode/ai/providers/openai-compatible", "@ai-sdk/openai-compatible"])

/**
 * Defaults for model servers on this machine or network, whichever engine they run. Such a server can process a long
 * prompt for minutes before it answers, so there is no response-header timeout, and OpenAI-compatible ones are asked to
 * stream their progress (`return_progress`, from llama.cpp; servers that don't know the field ignore it). Their output
 * may arrive unparsed (`unparsedOutput`): a leading `<think>` block is reasoning, and a tool call written as text gets a
 * note that it was not run.
 * Settings the user configured win. Nothing here starts, probes or requires a server.
 */
export const LocalServers = define({
  id: "shiftcode.local-servers",
  effect: Effect.fn("ShiftCodePlugin.LocalServers")(function* (ctx) {
    if (!App.shiftcode(yield* App.Service)) return
    yield* ctx.provider.transform((editor) => {
      for (const { provider } of editor.list()) {
        if (!LocalServer.isLocal(provider.settings?.baseURL)) continue
        const { return_progress: configured, ...settings } = provider.settings ?? {}
        const progress = provider.body?.return_progress ?? configured ?? true
        editor.update(provider.id, (draft) => {
          draft.settings = { ...settings, headerTimeout: settings.headerTimeout ?? false }
          if (!COMPATIBLE.has(Provider.packageName(provider.package) ?? "")) return
          const unparsed = { unparsedOutput: true }
          draft.compatibility = { ...provider.compatibility, ...unparsed }
          const { return_progress: _, ...body } = provider.body ?? {}
          // Some servers reject the field even when it is false, so turning it off leaves it out.
          draft.body = progress === false ? body : { ...body, return_progress: true }
        })
      }
    })
  }),
} satisfies PluginInternal.InternalPlugin)

const TITLE_LENGTH = 60

/** The first line with text, cut at a word, with its first letter capitalized. */
export function localTitle(text: string) {
  const line =
    text
      .split("\n")
      .map((item) => item.replace(/\s+/g, " ").trim())
      .find((item) => item.length > 0) ?? ""
  const cut =
    line.length <= TITLE_LENGTH
      ? line
      : `${line
          .slice(0, TITLE_LENGTH)
          .replace(/\s+\S*$/, "")
          .replace(/[\s,;:.-]+$/, "")}…`
  return cut.charAt(0).toUpperCase() + cut.slice(1)
}

/** The registered tool a call means: by its own name, that name in another case, or another harness's name for it. */
function registered(tools: ReadonlyArray<Tool.Info & { readonly id: string }>, called: string) {
  if (tools.some((tool) => tool.id === called || CodeModeTool.qualifiedName(tool) === called)) return called
  const same = tools.filter((tool) => tool.id.toLowerCase() === called.toLowerCase())
  if (same.length === 1) return same[0]!.id
  const alias = ToolAlias.tool(called)
  return tools.some((tool) => tool.id === alias) ? alias : called
}

const BUILT_IN = new Map<string, Schema.Struct.Fields>([
  [ReadTool.name, ReadTool.Input.fields],
  [WriteTool.name, WriteTool.Input.fields],
  [EditTool.name, EditTool.Input.fields],
  [GrepTool.name, GrepTool.Input.fields],
  [GlobTool.name, GlobTool.Input.fields],
  [ShellTool.name, ShellTool.Input.fields],
])

/** Whether the tool under this name is the built-in one: it takes the very same fields, perhaps next to others. */
function isBuiltIn(name: string, tool: Tool.Info) {
  const expected = BUILT_IN.get(name)
  const input = tool.input
  if (!expected || !Schema.isSchema(input) || !("fields" in input) || !isRecord(input.fields)) return false
  const fields = input.fields
  return Object.entries(expected).every(([key, field]) => fields[key] === field)
}

/** The hunks of an edit's patch, without the file header the model has no use for. */
function changedLines(files: unknown) {
  const file: unknown = Array.isArray(files) ? files[0] : undefined
  if (!isRecord(file) || typeof file.patch !== "string") return
  const start = file.patch.indexOf("@@ ")
  if (start < 0) return
  const hunks = file.patch.slice(start).trimEnd()
  if (hunks.length <= DIFF_LIMIT) return hunks
  return `${hunks.slice(0, hunks.lastIndexOf("\n", DIFF_LIMIT))}\n[diff cut; read the file for the rest]`
}

/** A copy of an object schema with the given property descriptions. Properties without one keep theirs. */
function describe(schema: SessionContext["tools"][string]["input"], descriptions: Record<string, string>) {
  if (!isRecord(schema.properties)) return schema
  return {
    ...schema,
    properties: Object.fromEntries(
      Object.entries(schema.properties).map(([name, property]) => [
        name,
        isRecord(property) && descriptions[name] ? { ...property, description: descriptions[name] } : property,
      ]),
    ),
  }
}

/** Which tool each instruction source is for. */
const GUIDES: Record<string, string> = {
  "core/skill-guidance": "skill",
  "core/codemode": "execute",
  "core/codemode-file": "execute",
  "core/codemode-agents": "execute",
}

/** The instructions part without the sources whose tool the request doesn't offer. */
function withoutUnusable(
  part: SessionContext["system"][number],
  tools: SessionContext["tools"],
  mcp: ReadonlySet<string>,
) {
  const sources = Option.getOrUndefined(decodeSources(part.metadata))?.experimental.instructions
  if (!sources) return part
  const kept = sources.filter((source) => {
    if (source.key === "core/mcp-guidance")
      return tools.execute !== undefined || Object.keys(tools).some((name) => mcp.has(name))
    const tool = GUIDES[source.key]
    return tool === undefined || tools[tool] !== undefined
  })
  if (kept.length === sources.length) return part
  return { ...part, text: Instructions.join(kept), metadata: { experimental: { instructions: kept } } }
}

const decodeSources = Schema.decodeUnknownOption(
  Schema.Struct({
    experimental: Schema.Struct({
      instructions: Schema.Array(Schema.Struct({ key: Instructions.Key, text: Schema.String })),
    }),
  }),
)

const inCore = (action: string) => CORE_ACTIONS.includes(action) || action === "external_directory"
