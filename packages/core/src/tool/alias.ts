export * as ToolAlias from "./alias.js"

// shiftcode: the tool and argument names other harnesses taught models. The Tools plugin runs calls that use them, and
// the stuck check reads them back from history, where a call keeps the name and arguments the model wrote.

const LISTINGS = ["ls", "listdir", "listdirectory"]

/** Built-in tools by other names, in lowercase without separators. Only names whose arguments translate as well. */
const TOOLS = new Map([
  ...LISTINGS.map((name) => [name, "read"] as const),
  ["readfile", "read"],
  ["writefile", "write"],
  ["writetofile", "write"],
  ["createfile", "write"],
  ["strreplace", "edit"],
  ["searchreplace", "edit"],
  ["replace", "edit"],
  ["bash", "shell"],
  ["executebash", "shell"],
  ["executecommand", "shell"],
  ["runcommand", "shell"],
  ["runshellcommand", "shell"],
  ["runterminalcmd", "shell"],
  ["shellcommand", "shell"],
  ["grepsearch", "grep"],
  ["searchfilecontent", "grep"],
  ["searchfiles", "grep"],
])

const PATH = {
  file_path: "path",
  filePath: "path",
  filepath: "path",
  filename: "path",
  file: "path",
  absolute_path: "path",
  target_file: "path",
}
const DIRECTORY = { directory: "path", dir_path: "path" }

/** Argument names by tool. Used only when the tool's own name is missing. */
const ARGUMENTS = new Map<string, Record<string, string>>([
  ["read", { ...PATH, ...DIRECTORY, start_line: "offset", max_lines: "limit" }],
  ["write", { ...PATH, contents: "content", file_text: "content", text: "content" }],
  [
    "edit",
    {
      ...PATH,
      old_string: "oldString",
      old_str: "oldString",
      oldText: "oldString",
      new_string: "newString",
      new_str: "newString",
      newText: "newString",
      replace_all: "replaceAll",
    },
  ],
  [
    "grep",
    {
      ...DIRECTORY,
      query: "pattern",
      regex: "pattern",
      glob: "include",
      include_pattern: "include",
      file_pattern: "include",
      case_sensitive: "caseSensitive",
      head_limit: "limit",
    },
  ],
  ["glob", DIRECTORY],
  [
    "shell",
    {
      cmd: "command",
      script: "command",
      timeout_ms: "timeout",
      cwd: "workdir",
      directory: "workdir",
      dir_path: "workdir",
      run_in_background: "background",
      is_background: "background",
    },
  ],
])

/** The built-in tool a name stands for, or the name itself. */
export function tool(name: string) {
  const lower = name.toLowerCase()
  return TOOLS.get(lower.replace(/[_-]/g, "")) ?? (ARGUMENTS.has(lower) ? lower : name)
}

/**
 * The arguments of a call to `name` as its built-in tool takes them. Those of any other tool stay as they are, but only
 * the caller knows whether a plugin replaced the built-in one.
 */
export function input(name: string, value: Record<string, unknown>): Record<string, unknown> {
  const target = tool(name)
  const aliases = ARGUMENTS.get(target)
  if (!aliases) return value
  const renamed = rename(value, aliases)
  if (target === "read") {
    const listed =
      renamed.path === undefined && LISTINGS.includes(name.toLowerCase().replace(/[_-]/g, ""))
        ? { ...renamed, path: "." }
        : renamed
    return withLimit(listed)
  }
  // JSON written as an object instead of its text.
  if (target === "write" && typeof renamed.content === "object" && renamed.content !== null)
    return typeof renamed.path === "string" && renamed.path.endsWith(".json")
      ? { ...renamed, content: `${JSON.stringify(renamed.content, null, 2)}\n` }
      : renamed
  if (target === "shell") return withSeconds(renamed, Number(value.timeout))
  // Claude Code's word for no limit, which grep doesn't take. Its default is the closest.
  if (target === "grep" && Number(value.head_limit) === 0 && Number(renamed.limit) === 0) {
    const { limit: _, ...rest } = renamed
    return rest
  }
  return renamed
}

/**
 * A `timeout` of up to two minutes, shell's own default, or of whole minutes was meant in seconds: `60` and `300` are,
 * `500` is half a second. One under the name `timeout_ms` never is.
 */
function withSeconds(value: Record<string, unknown>, seconds: number) {
  const meant = (seconds >= 1 && seconds <= 120) || (seconds > 0 && seconds < 1_000 && seconds % 60 === 0)
  return meant ? { ...value, timeout: Math.round(seconds * 1_000) } : value
}

function rename(value: Record<string, unknown>, aliases: Record<string, string>) {
  return Object.keys(value).reduce<Record<string, unknown>>((result, key) => {
    const name = Object.hasOwn(aliases, key) ? aliases[key]! : key
    if (name !== key && (Object.hasOwn(value, name) || Object.hasOwn(result, name))) return result
    result[name] = value[key]
    return result
  }, {})
}

/** Turns the `end_line` of a range into read's `limit`. */
function withLimit(value: Record<string, unknown>) {
  const { end_line, ...rest } = value
  const limit = Number(end_line) - Number(rest.offset ?? 1) + 1
  return end_line === undefined || rest.limit !== undefined || !Number.isInteger(limit) || limit < 1
    ? value
    : { ...rest, limit }
}
