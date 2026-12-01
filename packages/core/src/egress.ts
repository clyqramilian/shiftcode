export * as Egress from "./egress.js"

import { Egress } from "@opencode/schema/egress"
import { SessionID } from "@opencode/schema/session-id"
import { Clock, Context, Effect, Layer, Option, Schema } from "effect"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { sql } from "drizzle-orm"
import type { Database } from "./database/database.js"
import { KV } from "./kv.js"
import { KVTable } from "./kv/sql.js"
import { SessionStore } from "./session/store.js"

// shiftcode: a ledger of requests that carried session content off the machine. It keeps metadata only (time,
// host, purpose, size), in the KV table under the top-level session, so subagent traffic counts for the session
// the user is looking at.

export type Entry = Egress.Entry
export type Purpose = Egress.Purpose

export interface RecordInput {
  readonly sessionID: SessionID
  /** A URL or bare host name. */
  readonly destination: string
  readonly purpose: Purpose
  /** Set when the destination is not a real address and must not be taken for loopback or LAN. */
  readonly scope?: Egress.Scope
  readonly detail?: string
  readonly tokens?: number
}

export interface Interface {
  /** Records the request unless its destination is loopback. Never fails the caller. */
  readonly record: (input: RecordInput) => Effect.Effect<void>
  /** Entries for the top-level session `sessionID`, oldest first. */
  readonly list: (sessionID: SessionID) => Effect.Effect<Entry[]>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Egress") {}

const PREFIX = "egress:"
const decode = Schema.decodeUnknownOption(Egress.Entry)

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const kv = yield* KV.Service
    const store = yield* SessionStore.Service
    // Orders entries written in the same millisecond.
    let sequence = 0

    const root = Effect.fnUntraced(function* (sessionID: SessionID) {
      const seen = new Set<string>()
      let current = sessionID
      while (!seen.has(current)) {
        seen.add(current)
        const parent = (yield* store.get(current))?.parentID
        if (!parent) return current
        current = parent
      }
      return current
    })

    return Service.of({
      record: Effect.fn("Egress.record")(
        function* (input) {
          const host = hostOf(input.destination)
          const scope = input.scope ?? classify(host)
          if (scope === "local") return
          const time = yield* Clock.currentTimeMillis
          const owner = yield* root(input.sessionID)
          const entry: Entry = {
            time,
            sessionID: input.sessionID,
            host,
            scope,
            purpose: input.purpose,
            ...(input.detail ? { detail: input.detail } : {}),
            ...(input.tokens !== undefined ? { tokens: Math.round(input.tokens) } : {}),
          }
          sequence = (sequence + 1) % 1_000_000
          yield* kv.set(
            `${PREFIX}${owner}:${String(time).padStart(15, "0")}:${String(sequence).padStart(6, "0")}`,
            entry,
          )
        },
        Effect.ignoreCause({ log: "Warn", message: "Egress ledger write failed" }),
      ),
      list: Effect.fn("Egress.list")(function* (sessionID) {
        const prefix = `${PREFIX}${sessionID}:`
        const entries: Entry[] = []
        let after: string | undefined
        do {
          const page = yield* kv.scan({ prefix, after, limit: 1000 })
          entries.push(...page.entries.map((item) => decode(item.value)).flatMap(Option.toArray))
          after = page.next
        } while (after)
        return entries
      }),
    })
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [KV.node, SessionStore.node] })

/**
 * Deletes a deleted session's ledger: the entries filed under it as a top-level session, and its own entries filed
 * under an ancestor. Runs in the session's deletion projection, since KV rows have no foreign key to cascade from.
 * Compares prefixes with substr, because `_` in session IDs is a LIKE wildcard.
 */
export const removeSession = (db: Database.Interface["db"], sessionID: SessionID) => {
  const own = `${PREFIX}${sessionID}:`
  return db
    .delete(KVTable)
    .where(
      sql`substr(${KVTable.key}, 1, ${PREFIX.length}) = ${PREFIX} and (substr(${KVTable.key}, 1, ${own.length}) = ${own} or json_extract(${KVTable.value}, '$.sessionID') = ${sessionID})`,
    )
    .run()
    .pipe(Effect.orDie)
}

/** The host of a URL, or the input itself when it is already a host. Lower case, without IPv6 brackets. */
export function hostOf(destination: string) {
  const host = URL.canParse(destination) ? new URL(destination).hostname : destination
  return host.toLowerCase().replace(/^\[|\]$/g, "")
}

/** About four characters per token. Binary media is sent base64-encoded, at four characters per three bytes. */
export function estimateTokens(value: unknown) {
  let media = 0
  const text = JSON.stringify(value, (_, item) => {
    if (!(item instanceof Uint8Array)) return item
    media += item.byteLength
    return undefined
  })
  return Math.ceil(((text?.length ?? 0) + (media * 4) / 3) / 4)
}

/** Where a host lives: this machine, a private network, or anywhere else. */
export function classify(host: string): "local" | Egress.Scope {
  if (host === "" || host === "localhost" || host.endsWith(".localhost")) return "local"
  if (host === "::1" || host === "::" || host === "0.0.0.0" || /^(::ffff:)?127\./.test(host)) return "local"
  // IPv6: unique-local and link-local addresses are private.
  if (host.includes(":")) return /^(f[cd]|fe[89ab])[0-9a-f]*:/.test(host) ? "lan" : "external"
  if (/^(10|192\.168|169\.254)\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) return "lan"
  // Carrier-grade NAT, which Tailscale uses for the devices on a tailnet.
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return "lan"
  // Single-label names (`studio`) and private suffixes resolve on the local network.
  if (!host.includes(".") || /\.(local|lan|internal|home\.arpa)$/.test(host)) return "lan"
  return "external"
}
