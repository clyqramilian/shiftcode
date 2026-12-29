export * as ShiftCodeCore from "./shiftcode-core.js"

// shiftcode: what the Core plugin and session context both need to know about Core. Session context can't import
// shiftcode.ts, which imports modules that import session context.

import { Agent } from "../agent.js"
import type { Mcp } from "../mcp/index.js"
import { Permission } from "../permission.js"
import { McpTool } from "../tool/mcp.js"

export const id = Agent.ID.make("core")

/** T3 Code names its server for the thread it serves, such as `t3-code-0f3a…`, and `t3-code` in older versions. */
const T3_SERVER = /^t3-code(-|$)/

/**
 * T3 Code's server has over 80 tools, whose schemas would be most of a local model's prompt. Core carries the ones that
 * delegate work and follow threads; rules in `agents.core.permissions` add others.
 */
const T3_TOOLS = new Set([
  "orchestrator_capabilities",
  "delegate_task",
  "task_status",
  "task_cancel",
  "t3_environment_links",
  "t3_thread_launch",
  "t3_thread_list",
  "t3_thread_read",
  "t3_thread_send",
  "t3_thread_wait",
])

/** Whether Core carries an MCP tool that no rule names. */
export const carries = (tool: Pick<Mcp.Tool, "server" | "name">) =>
  !T3_SERVER.test(tool.server) || T3_TOOLS.has(tool.name)

export const action = (tool: Pick<Mcp.Tool, "server" | "name">) => McpTool.name(tool.server, tool.name)

/**
 * Rules that go after the session's. A session that allows everything, as T3 Code's full access does, also allows
 * `execute`, and MCP tools would move into it. Core doesn't offer `execute` unless its own rules do, so without this
 * they would be out of reach.
 */
export const last = (agent: Pick<Agent.Info, "id" | "permissions">): Permission.Ruleset =>
  agent.id === id && Permission.isActionDenied("execute", agent.permissions)
    ? [{ action: "execute", resource: "*", effect: "deny" }]
    : []
