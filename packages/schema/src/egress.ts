export * as Egress from "./egress.js"

import { Schema } from "effect"
import { optional } from "./schema.js"
import { SessionID } from "./session-id.js"

// shiftcode: the egress ledger records what a session sent off the machine, as metadata only.

/** Why session content left the machine. */
export const Purpose = Schema.Literals([
  "model",
  "compaction",
  "title",
  "generate",
  "webfetch",
  "websearch",
  "claude_code",
  "mcp",
]).annotate({ identifier: "Egress.Purpose" })
export type Purpose = typeof Purpose.Type

/** `lan` is a private-network or single-label host; `external` is everything else. Loopback is never recorded. */
export const Scope = Schema.Literals(["external", "lan"]).annotate({ identifier: "Egress.Scope" })
export type Scope = typeof Scope.Type

/** One outbound request that carried session content. Never holds the content itself. */
export interface Entry extends Schema.Schema.Type<typeof Entry> {}
export const Entry = Schema.Struct({
  time: Schema.Finite.annotate({ description: "Milliseconds since the Unix epoch" }),
  /** The session that made the request; a subagent's requests are listed under its top-level session. */
  sessionID: SessionID,
  host: Schema.String,
  scope: Scope,
  purpose: Purpose,
  /** The model, MCP server or tool behind the request. */
  detail: Schema.String.pipe(optional),
  /** Approximate input tokens sent, where the request size is known. */
  tokens: Schema.Finite.pipe(optional),
}).annotate({ identifier: "Egress.Entry" })
