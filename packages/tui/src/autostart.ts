// shiftcode: start the local model servers a session depends on when the TUI opens.
//
// Each server is started only when it does not already answer, and runs detached, so it keeps serving other
// clients after shiftcode exits.
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Global } from "@opencode/util/global"

export type Settings = { readonly lmstudio?: boolean; readonly moeshift?: boolean }

export type Server = {
  readonly name: string
  /** OpenAI-compatible model list that answers once the server is up. */
  readonly probe: string
  readonly commands: readonly string[]
  readonly args: readonly string[]
}

/** MoEShift isn't available on Windows, so its server is neither offered nor started there. */
export const available = (key: keyof Settings, platform: NodeJS.Platform = process.platform) =>
  key !== "moeshift" || platform !== "win32"

export const servers = {
  lmstudio: {
    name: "LM Studio",
    probe: "http://127.0.0.1:1234/v1/models",
    commands: ["lms", path.join(os.homedir(), ".lmstudio", "bin", "lms")],
    args: ["server", "start"],
  },
  moeshift: {
    name: "MoEShift",
    probe: "http://127.0.0.1:8080/v1/models",
    commands: ["moeshift", path.join(os.homedir(), ".local", "bin", "moeshift")],
    args: [],
  },
} satisfies Record<keyof Settings, Server>

export async function answers(url: string) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1_000) })
    return response.ok
  } catch {
    return false
  }
}

// Windows finds `lms` as `lms.exe` or `lms.cmd`; the others are tried in PATHEXT order.
const extensions = (platform: NodeJS.Platform = process.platform) =>
  platform === "win32" ? ["", ...(process.env.PATHEXT ?? ".EXE;.CMD;.BAT").toLowerCase().split(";").filter(Boolean)] : [""]

export function executable(candidates: readonly string[]) {
  const exists = (full: string) => extensions().map((extension) => full + extension).find((item) => fs.existsSync(item))
  for (const candidate of candidates) {
    if (candidate.includes(path.sep) || candidate.includes("/")) {
      const found = exists(candidate)
      if (found) return found
      continue
    }
    for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
      const found = directory ? exists(path.join(directory, candidate)) : undefined
      if (found) return found
    }
  }
}

/** The log file a started server writes to. */
export const logPath = (key: keyof Settings) => path.join(Global.Path.state, `${key}.log`)

export type Outcome =
  | { readonly type: "running" | "started"; readonly server: Server; readonly log?: string }
  | { readonly type: "missing"; readonly server: Server }
  | { readonly type: "failed"; readonly server: Server; readonly message: string }

async function ensure(key: keyof Settings): Promise<Outcome> {
  const server = servers[key]
  if (await answers(server.probe)) return { type: "running", server }
  const command = executable(server.commands)
  if (!command) return { type: "missing", server }
  const log = logPath(key)
  try {
    fs.mkdirSync(path.dirname(log), { recursive: true })
    const out = fs.openSync(log, "a")
    const child = spawn(command, [...server.args], { detached: true, windowsHide: true, stdio: ["ignore", out, out] })
    fs.closeSync(out)
    return await new Promise<Outcome>((resolve) => {
      child.once("error", (error) => resolve({ type: "failed", server, message: error.message }))
      child.once("spawn", () => {
        child.unref()
        resolve({ type: "started", server, log })
      })
    })
  } catch (error) {
    return { type: "failed", server, message: error instanceof Error ? error.message : String(error) }
  }
}

/** Starts every enabled server that does not already answer. */
export function start(settings: Settings | undefined) {
  const keys = (Object.keys(servers) as Array<keyof Settings>).filter((key) => settings?.[key] && available(key))
  return Promise.all(keys.map(ensure))
}
