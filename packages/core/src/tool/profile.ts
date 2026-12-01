export * as ToolProfile from "./profile.js"

import { AssistantMessage, type LLMEvent, type LLMRequest, ToolMessage } from "@opencode/ai/effect"
import { isRecord } from "@opencode/util/record"

// shiftcode: the model sees its tools in the shape of another harness. Only names and top-level parameter keys
// change, at the model request boundary: definitions and past calls on the way out, calls on the way back in. Stored
// sessions, permissions, the TUI and Code Mode keep opencode's names.

interface Shape {
  readonly name: string
  /** opencode parameter -> model parameter. */
  readonly params?: Readonly<Record<string, string>>
  /** Replaces a description that names opencode's parameters or tools. */
  readonly description?: string
}

/** opencode tool name -> the shape the model sees. */
export type Profile = ReadonlyMap<string, Shape>

// Tool and parameter names of Qwen Code (github.com/QwenLM/qwen-code, packages/core/src/tools/tool-names.ts and the
// tool classes beside it, Apache-2.0), the agent harness Qwen models are trained with. Descriptions stay opencode's
// short ones; each tool keeps its own behavior, so `offset` stays 1-based and grep stays case-sensitive.
const qwen: Profile = new Map<string, Shape>([
  ["read", { name: "read_file", params: { path: "file_path" } }],
  ["write", { name: "write_file", params: { path: "file_path" } }],
  [
    "edit",
    {
      name: "edit",
      params: { path: "file_path", oldString: "old_string", newString: "new_string", replaceAll: "replace_all" },
      description:
        "Replace exact text in a file. Keep the indentation from read_file output and leave out its `<line>: ` prefix. old_string must match exactly once; add surrounding context to make it unique, or set replace_all to change every occurrence.",
    },
  ],
  ["shell", { name: "run_shell_command", params: { workdir: "directory", background: "is_background" } }],
  ["grep", { name: "grep_search", params: { include: "glob", caseSensitive: "case_sensitive" } }],
  ["webfetch", { name: "web_fetch" }],
  ["websearch", { name: "web_search" }],
  ["todowrite", { name: "todo_write" }],
  ["question", { name: "ask_user_question" }],
  ["subagent", { name: "agent", params: { agent: "subagent_type" } }],
])

export function get(name: "opencode" | "qwen" | undefined): Profile | undefined {
  return name === "qwen" ? qwen : undefined
}

/** The name the model sees for an opencode tool. */
export function name(profile: Profile | undefined, tool: string) {
  return profile?.get(tool)?.name ?? tool
}

/** Tool definitions as the model sees them. */
export function definitions<
  T extends { readonly name: string; readonly description: string; readonly inputSchema: unknown },
>(profile: Profile, tools: ReadonlyArray<T>): Array<T> {
  return tools.map((tool) => {
    const shape = profile.get(tool.name)
    if (!shape) return tool
    return {
      ...tool,
      name: shape.name,
      description: shape.description ?? tool.description,
      inputSchema: renameSchema(tool.inputSchema, shape.params),
    }
  })
}

/**
 * Past tool calls and results as the model sees them. Every call is mapped by the same table whatever tools the
 * request offers, so a history renders identically on each request and the provider's prompt cache keeps matching.
 */
export function messages(profile: Profile, input: LLMRequest["messages"]): LLMRequest["messages"] {
  return input.map((message) => {
    if (message.role === "assistant") {
      const content = message.content.map((part) => {
        if (part.type === "tool-call") return call(profile, part)
        if (part.type === "tool-result") return result(profile, part)
        return part
      })
      return content.every((part, index) => part === message.content[index])
        ? message
        : new AssistantMessage({ ...message, content })
    }
    if (message.role === "tool") {
      const content = message.content.map((part) => result(profile, part))
      return content.every((part, index) => part === message.content[index])
        ? message
        : new ToolMessage({ ...message, content })
    }
    return message
  })
}

/** Maps a model's tool events back to opencode's tool names and parameters. */
export function fromModel(profile: Profile) {
  const reverse = new Map(
    Array.from(profile, ([tool, shape]) => [
      shape.name,
      { name: tool, params: shape.params && Object.fromEntries(Object.entries(shape.params).map(([a, b]) => [b, a])) },
    ]),
  )
  return (event: LLMEvent): LLMEvent => {
    switch (event.type) {
      case "tool-input-start":
      case "tool-input-end":
      case "tool-input-error":
      case "tool-result": {
        const target = reverse.get(event.name)
        return target ? { ...event, name: target.name } : event
      }
      case "tool-input-delta": {
        const target = reverse.get(event.name)
        if (!target) return event
        return {
          ...event,
          name: target.name,
          ...(event.input === undefined ? {} : { input: renameKeys(event.input, target.params) }),
        }
      }
      case "tool-call": {
        const target = reverse.get(event.name)
        return target ? { ...event, name: target.name, input: renameKeys(event.input, target.params) } : event
      }
      default:
        return event
    }
  }
}

function call<T extends { readonly name: string; readonly input: unknown }>(profile: Profile, part: T): T {
  const shape = profile.get(part.name)
  return shape ? { ...part, name: shape.name, input: renameKeys(part.input, shape.params) } : part
}

function result<T extends { readonly name: string }>(profile: Profile, part: T): T {
  const shape = profile.get(part.name)
  return shape ? { ...part, name: shape.name } : part
}

function renameKeys(value: unknown, params: Shape["params"]) {
  if (!params || !isRecord(value)) return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [params[key] ?? key, item]))
}

function renameSchema(schema: unknown, params: Shape["params"]) {
  if (!params || !isRecord(schema)) return schema
  return {
    ...schema,
    properties: renameKeys(schema.properties, params),
    ...(Array.isArray(schema.required) ? { required: schema.required.map((key) => params[key] ?? key) } : {}),
  }
}
