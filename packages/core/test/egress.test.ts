import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Database } from "@opencode/core/database/database"
import { Egress } from "@opencode/core/egress"
import { Project } from "@opencode/core/project"
import { ProjectTable } from "@opencode/core/project/sql"
import { AbsolutePath } from "@opencode/core/schema"
import { SessionTable } from "@opencode/core/session/sql"
import { Session } from "@opencode/schema/session"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { testEffect } from "./lib/effect"

const it = testEffect(LayerNode.compile(LayerNode.group([Egress.node, Database.node])))

const insertSession = (id: Session.ID, parent?: Session.ID) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    yield* db
      .insert(ProjectTable)
      .values({ id: Project.ID.global, worktree: AbsolutePath.make("/project"), sandboxes: [] })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
    yield* db
      .insert(SessionTable)
      .values({
        id,
        parent_id: parent,
        project_id: Project.ID.global,
        slug: id,
        directory: "/project",
        version: "test",
      })
      .run()
      .pipe(Effect.orDie)
  })

describe("Egress.classify", () => {
  test.each([
    ["localhost", "local"],
    ["127.0.0.1", "local"],
    ["::1", "local"],
    ["0.0.0.0", "local"],
    ["moeshift.localhost", "local"],
    ["192.168.1.20", "lan"],
    ["10.0.0.5", "lan"],
    ["172.20.1.1", "lan"],
    ["100.101.102.103", "lan"],
    ["fd12:3456::1", "lan"],
    ["fe80::1", "lan"],
    ["studio", "lan"],
    ["mac-studio.local", "lan"],
    ["172.32.0.1", "external"],
    ["100.128.0.1", "external"],
    ["2001:db8::1", "external"],
    ["opencode.ai", "external"],
    ["api.anthropic.com", "external"],
  ] as const)("%s is %s", (host, scope) => {
    expect(Egress.classify(host)).toBe(scope)
  })

  test("reads the host from a URL", () => {
    expect(Egress.hostOf("http://127.0.0.1:8080/v1")).toBe("127.0.0.1")
    expect(Egress.hostOf("http://[::1]:1234/v1")).toBe("::1")
    expect(Egress.hostOf("https://OpenCode.ai/inference/openai/v1")).toBe("opencode.ai")
    expect(Egress.hostOf("api.anthropic.com")).toBe("api.anthropic.com")
  })

  test("estimates tokens from text and media size", () => {
    expect(Egress.estimateTokens("a".repeat(398))).toBe(100)
    // `{}` plus 300 bytes sent as 400 base64 characters.
    expect(Egress.estimateTokens({ data: new Uint8Array(300) })).toBe(101)
  })
})

describe("Egress ledger", () => {
  it.effect("records non-local destinations in order and never loopback", () =>
    Effect.gen(function* () {
      const egress = yield* Egress.Service
      const sessionID = Session.ID.make("ses_egress_order")
      yield* egress.record({ sessionID, destination: "http://127.0.0.1:8080/v1", purpose: "model" })
      yield* egress.record({
        sessionID,
        destination: "https://opencode.ai/inference/openai/v1",
        purpose: "compaction",
        detail: "opencode/big-pickle",
        tokens: 41_000.4,
      })
      yield* egress.record({ sessionID, destination: "http://192.168.1.20:8080/v1", purpose: "model" })
      yield* egress.record({ sessionID, destination: "exa", purpose: "websearch", scope: "external" })

      const entries = yield* egress.list(sessionID)
      expect(entries.map((entry) => [entry.host, entry.scope, entry.purpose])).toEqual([
        ["opencode.ai", "external", "compaction"],
        ["192.168.1.20", "lan", "model"],
        ["exa", "external", "websearch"],
      ])
      expect(entries[0]).toMatchObject({ sessionID, detail: "opencode/big-pickle", tokens: 41_000 })
      expect(yield* egress.list(Session.ID.make("ses_egress_other"))).toEqual([])
    }),
  )

  it.effect("lists a subagent's requests under its top-level session", () =>
    Effect.gen(function* () {
      const egress = yield* Egress.Service
      const root = Session.ID.make("ses_egress_root")
      const child = Session.ID.make("ses_egress_child")
      const grandchild = Session.ID.make("ses_egress_grandchild")
      yield* insertSession(root)
      yield* insertSession(child, root)
      yield* insertSession(grandchild, child)

      yield* egress.record({ sessionID: root, destination: "https://openrouter.ai/api/v1", purpose: "model" })
      yield* egress.record({ sessionID: grandchild, destination: "https://example.com/page", purpose: "webfetch" })

      const entries = yield* egress.list(root)
      expect(entries.map((entry) => [entry.sessionID, entry.host])).toEqual([
        [root, "openrouter.ai"],
        [grandchild, "example.com"],
      ])
      expect(yield* egress.list(grandchild)).toEqual([])
    }),
  )
})
