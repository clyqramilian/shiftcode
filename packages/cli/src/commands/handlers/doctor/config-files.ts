export * as ConfigFiles from "./config-files"

import { existsSync } from "node:fs"
import { readFile, realpath } from "node:fs/promises"
import path from "node:path"
import type { ConfigEntry } from "@opencode/client"
import { Product } from "@opencode/util/product"
import { isRecord } from "@opencode/util/record"
import { type ParseError, parse, printParseErrorCode } from "jsonc-parser"

// shiftcode: the config files behind the server's config. The server drops a file it can't parse and only logs it, so
// the files are read again here, and only here are they known by the keys the user wrote.

export type File = {
  readonly path: string
  readonly raw: Record<string, unknown>
  /** Whether the server uses the file. */
  readonly loaded: boolean
  readonly error?: string
}

const NAMES = [`${Product.config}.json`, `${Product.config}.jsonc`]

/** The config files that exist, from lowest to highest priority; files the server didn't load come last. */
export async function read(entries: readonly ConfigEntry[], directory: string): Promise<readonly File[]> {
  const loaded = entries.flatMap((entry) => (entry.type === "document" && entry.path ? [entry.path] : []))
  const directories = entries.flatMap((entry) => (entry.type === "directory" ? [entry.path] : []))
  const candidates = [
    ...loaded,
    ...[
      ...directories,
      ...ancestors(directory).flatMap((item) => [item, path.join(item, `.${Product.config}`)]),
    ].flatMap((item) => NAMES.map((name) => path.join(item, name))),
    ...(process.env.OPENCODE_CONFIG ? [path.resolve(process.env.OPENCODE_CONFIG)] : []),
  ].filter((file) => existsSync(file))
  // A directory can be reached by two names, such as /tmp and /private/tmp.
  const files = new Map<string, string>()
  for (const file of candidates) {
    const real = await realpath(file)
    if (!files.has(real)) files.set(real, file)
  }
  return Promise.all(
    [...files.values()].map(async (file): Promise<File> => {
      const text = await readFile(file, "utf8").catch(() => undefined)
      if (text === undefined) return { path: file, raw: {}, loaded: loaded.includes(file), error: "cannot be read" }
      const errors: ParseError[] = []
      const raw: unknown = parse(text, errors, { allowTrailingComma: true })
      const base = { path: file, raw: isRecord(raw) ? raw : {}, loaded: loaded.includes(file) }
      // The server parses the text after filling in {env:} and {file:}, so what it loaded is right by definition.
      if (base.loaded) return base
      const first = errors[0]
      if (first) return { ...base, error: `${describe(first)} at ${position(text, first.offset)}` }
      return isRecord(raw) ? base : { ...base, error: "the file is not a JSON object" }
    }),
  )
}

export type Location = { readonly file: string; readonly key: string }

/**
 * Where to set a provider's setting: the file whose value counts now, or else the last one that has the provider, or
 * else the global file. OpenCode's older `provider` and newer `providers` name some settings differently.
 */
export function provider(
  files: readonly File[],
  fallback: string,
  id: string,
  setting: { readonly provider: readonly string[]; readonly providers: readonly string[] },
): Location {
  const places = files
    .filter((file) => file.loaded)
    .flatMap((file) =>
      (["provider", "providers"] as const).map((style) => ({ file, style, keys: [style, id, ...setting[style]] })),
    )
  const found =
    places.findLast((place) => get(place.file.raw, place.keys) !== undefined) ??
    places.findLast((place) => get(place.file.raw, [place.style, id]) !== undefined)
  if (found) return { file: found.file.path, key: key(found.keys) }
  const global = files.find((file) => file.path === fallback)
  const style = global && isRecord(global.raw.providers) ? "providers" : "provider"
  return { file: fallback, key: key([style, id, ...setting[style]]) }
}

/** Where to set an agent's setting, which older configs have under `agent`. */
export function agent(files: readonly File[], fallback: string, id: string, name: string): Location {
  const found = files
    .filter((file) => file.loaded)
    .flatMap((file) => (["agent", "agents"] as const).map((style) => ({ file, keys: [style, id, name] })))
    .findLast((place) => get(place.file.raw, place.keys) !== undefined)
  return { file: found?.file.path ?? fallback, key: key(found?.keys ?? ["agents", id, name]) }
}

/** The file whose top-level key counts now, or else the global one. */
export function top(files: readonly File[], fallback: string, name: string): Location {
  return { file: files.findLast((file) => file.loaded && file.raw[name] !== undefined)?.path ?? fallback, key: name }
}

/** The global file to write to: the one that exists, as the server's own updates choose it. */
export function globalFile(directory: string) {
  return (
    NAMES.map((name) => path.join(directory, name)).findLast((file) => existsSync(file)) ??
    path.join(directory, NAMES[0]!)
  )
}

export function ancestors(directory: string): string[] {
  const parent = path.dirname(directory)
  return parent === directory ? [directory] : [directory, ...ancestors(parent)]
}

function get(value: unknown, keys: readonly string[]): unknown {
  return keys.reduce<unknown>((current, name) => (isRecord(current) ? current[name] : undefined), value)
}

function key(keys: readonly string[]) {
  return keys
    .map((name, index) => (/^[A-Za-z_][\w-]*$/.test(name) ? `${index ? "." : ""}${name}` : `[${JSON.stringify(name)}]`))
    .join("")
}

/** `CommaExpected` as "comma expected". */
function describe(error: ParseError) {
  return printParseErrorCode(error.error)
    .replace(/(?<=[a-z])(?=[A-Z])/g, " ")
    .toLowerCase()
}

function position(text: string, offset: number) {
  const before = text.slice(0, offset).split("\n")
  return `line ${before.length}, column ${before.at(-1)!.length + 1}`
}
