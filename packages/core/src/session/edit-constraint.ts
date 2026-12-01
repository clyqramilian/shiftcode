export * as EditConstraint from "./edit-constraint.js"

import { isUtf8 } from "node:buffer"
import type { ContentPart, LLMRequest } from "@opencode/ai/effect"
import type { Model } from "@opencode/schema/model"
import { Bom } from "@opencode/util/bom"
import { isRecord } from "@opencode/util/record"
import { Effect } from "effect"
import { FileAccess } from "../file-access.js"
import { Flag } from "../flag.js"
import { EditTool } from "../tool/plugin/edit.js"

// shiftcode: MoEShift's edit substring constraint (MoEShift's `substring-edit-constraint` branch). While the model
// writes an edit call's old text, MoEShift allows only tokens that keep it an exact substring of the target file, so
// a misremembered line can't fail the edit and cost a local model another full round trip. The files travel in the
// request body beside the prompt, never in it: they add no prefill and leave the prompt cache alone.

/** The provider the field is for. */
export const providerID = "moeshift"
/** MoEShift skips larger files, so they aren't sent. */
export const FILE_LIMIT = 1024 * 1024
/**
 * All files together. Twice the largest file MoEShift accepts, and far more than the files a session usually reads,
 * while the body stays a few MB that a localhost server parses in milliseconds. Newest files go first.
 */
export const TOTAL_LIMIT = 2 * 1024 * 1024

// Tools whose past calls show the model a file it may edit next. All three name it `path`.
const SEEN = new Set(["read", EditTool.name, "write"])

type Definition = { readonly name: string; readonly inputSchema?: unknown }

/**
 * Captures Location-scoped dependencies, like SessionStep.make. The returned function gives the files the history's
 * read, edit and write calls name, as they are on disk now, keyed by absolute path and newest first; undefined
 * unless the `edit_constraint` flag is on and the model is MoEShift's.
 */
export const make = Effect.gen(function* () {
  const flags = yield* Flag.Service
  const access = yield* FileAccess.Service

  // Resolved like the edit tool resolves its path, under the caller's working directory. The edit tool matches the LF
  // view of a file first, which is also what read showed the model, so that is the text sent.
  const current = (path: string) =>
    Effect.gen(function* () {
      const target = yield* access.resolve({ path, kind: "file" })
      // A file on another machine is fetched over the network on every request; MoEShift couldn't match its path.
      if (target.machine !== undefined) return undefined
      const result = yield* target.environment.files.read(target.absolute, { offset: 0, length: FILE_LIMIT + 1 })
      // The edit tool refuses files that aren't UTF-8.
      if (result.info.size > FILE_LIMIT || !isUtf8(result.bytes)) return undefined
      return { path: target.absolute, text: Bom.decodeBytes(result.bytes).text.replaceAll("\r\n", "\n") }
    }).pipe(Effect.orElseSucceed(() => undefined))

  return Effect.fn("EditConstraint.files")(function* (model: Model.Ref, messages: LLMRequest["messages"]) {
    if (model.providerID !== providerID || !(yield* flags.enabled("edit_constraint"))) return undefined
    const found = yield* Effect.forEach(seen(messages), current, { concurrency: 8 })
    const kept = found
      .filter((file) => file !== undefined)
      .reduce(
        (result, file) => {
          const size = Buffer.byteLength(file.text)
          if (file.path in result.files || result.total + size > TOTAL_LIMIT) return result
          return { files: { ...result.files, [file.path]: file.text }, total: result.total + size }
        },
        { files: {} as Record<string, string>, total: 0 },
      )
    return Object.keys(kept.files).length === 0 ? undefined : kept.files
  })
})

/**
 * The request-body field, with the argument names the model sees for the edit tool. `registered` is the edit tool's
 * definition before the request reshapes it, and `advertised` the same definition as sent, after plugin hooks and a
 * tool profile may have renamed its parameters. Undefined when there are no files or edit isn't offered as a tool.
 */
export function body(
  files: Readonly<Record<string, string>> | undefined,
  registered: Definition | undefined,
  advertised: Definition | undefined,
) {
  if (!files || !registered || !advertised) return undefined
  const before = properties(registered)
  const after = properties(advertised)
  // A renamed parameter keeps its schema, so the advertised key holding the same schema is the name the model uses.
  const name = (key: keyof typeof EditTool.Input.fields) =>
    Object.keys(after).find((candidate) => JSON.stringify(after[candidate]) === JSON.stringify(before[key]))
  const path = name("path")
  const text = name("oldString")
  if (!path || !text) return undefined
  return { moeshift: { substring_constraint: { path_argument: path, text_argument: text, files } } }
}

/** Paths named by past read, edit and write calls, newest first, each once. */
function seen(messages: LLMRequest["messages"]) {
  const paths = messages
    .flatMap((message): ReadonlyArray<ContentPart> => message.content)
    .flatMap((part) =>
      part.type === "tool-call" && SEEN.has(part.name) && isRecord(part.input) && typeof part.input.path === "string"
        ? [part.input.path]
        : [],
    )
  return [...new Set(paths.toReversed())]
}

function properties(definition: Definition) {
  const schema = definition.inputSchema
  return isRecord(schema) && isRecord(schema.properties) ? schema.properties : {}
}
