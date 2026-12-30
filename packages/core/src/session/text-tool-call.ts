export * as TextToolCall from "./text-tool-call.js"

// shiftcode: notices a tool call that a model wrote as text because its server did not recognize it. Such a call never
// runs: the same text can come from a file the model quotes. The model is told instead, so a wrong guess costs a step.

import type { TextRequest } from "@opencode/ai/effect"
import { isRecord } from "@opencode/util/record"
import { Option, Schema } from "effect"

/** The note's `metadata.notice`. */
export const NOTICE = "text-tool-call"

export const NOTE =
  "Your last response ends with a tool call written as text, so it was not run. If you meant to run it, call the tool through the tool interface. Otherwise, finish your response."

const HERMES = "<tool_call>"
const HERMES_END = "</tool_call>"
const MISTRAL = "[TOOL_CALLS]"

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

/** Whether `text` ends with a complete call to one of `tools`, in the Hermes, Qwen or Mistral format or as only JSON. */
export function ends(text: string, tools: TextRequest["tools"]) {
  const name = calledName(text.trim())
  return name !== undefined && names(tools).includes(name)
}

const names = (tools: TextRequest["tools"]): ReadonlyArray<string> =>
  tools.flatMap((tool) =>
    tool.type === "namespace" ? names(tool.tools).map((name) => `${tool.name}_${name}`) : [tool.name],
  )

function calledName(text: string) {
  // Qwen3-Coder sometimes leaves out the opening tag and still writes the closing one.
  const body = text.endsWith(HERMES_END) ? text.slice(0, -HERMES_END.length).trimEnd() : text
  const xml = body.endsWith("</function>") ? body.lastIndexOf("<function=") : -1
  if (xml >= 0) return /^<function=([^>\n]+)>/.exec(body.slice(xml))?.[1]
  if (body !== text) return jsonName(body.slice(body.lastIndexOf(HERMES) + HERMES.length))
  const mistral = text.lastIndexOf(MISTRAL)
  if (mistral < 0) return jsonName(text)
  // A JSON list of calls, or in newer models `name[ARGS]{...}` or `name{...}`.
  const call = text.slice(mistral + MISTRAL.length).trim()
  const header = /^([\w.-]+)(?:\[CALL_ID\]\w+)?(?:\[ARGS\])?\s*(?=\{)/.exec(call)
  if (!header) return jsonName(call)
  return isRecord(parse(call.slice(header[0].length))) ? header[1] : undefined
}

function jsonName(text: string) {
  const value = parse(text)
  const call: unknown = Array.isArray(value) ? value.at(-1) : value
  // Llama calls the arguments parameters.
  if (!isRecord(call) || typeof call.name !== "string" || !isRecord(call.arguments ?? call.parameters)) return
  return call.name
}

const parse = (text: string) => Option.getOrUndefined(decodeJson(text))
