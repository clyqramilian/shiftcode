import { describe, expect, test } from "bun:test"
import { CodeModeCatalog } from "@opencode/core/codemode/catalog"
import { CodeModeInstructions } from "@opencode/core/codemode/instructions"
import { Effect } from "effect"
import { it } from "./lib/effect"
import { readInitial, readUpdate } from "./lib/instructions"

// shiftcode release builds render the Code Mode catalog compactly: namespaces and how to search them.
const tool = (name: string, description: string, pinned = false): CodeModeCatalog.Tool => ({
  type: "tool",
  name,
  description,
  signature: `tools.${name}({\n  text: string,\n}): Promise<string>`,
  pinned,
})
const namespace = (name: string, description: string, tools: CodeModeCatalog.Tool[]): CodeModeCatalog.Namespace => ({
  type: "namespace",
  name,
  description,
  tools,
})
const worktree = tool("worktree_create", "Create a named worktree.", true)
const inventory = {
  tools: [
    namespace("opencode", "Tools for managing sessions. And more detail that costs tokens.", [
      worktree,
      tool("models", "Search models."),
    ]),
  ],
}

describe("compact Code Mode catalog", () => {
  test("lists no signature, pinned tools included", () => {
    const summary = CodeModeCatalog.summarize(inventory, { compact: true })
    expect(summary.namespaces[0]?.entries).toEqual([])
    expect(summary.namespaces[0]?.tools).toEqual(["opencode.models", "opencode.worktree_create"])
    // Outside release builds pinned tools are always listed.
    expect(CodeModeCatalog.summarize(inventory).namespaces[0]?.entries.map((entry) => entry.path)).toContain(
      "opencode.worktree_create",
    )
  })

  it.effect("names each namespace with its first sentence and explains search", () =>
    Effect.gen(function* () {
      const initial = yield* readInitial(CodeModeInstructions.make(inventory, { compact: true }))
      expect(initial.text.endsWith("- opencode (2 tools) // Tools for managing sessions.")).toBe(true)
      expect(initial.text).not.toContain("And more detail")
      expect(initial.text).not.toContain(worktree.signature)
      expect(initial.text).toContain('await search("words")')
      expect(initial.text).toContain("{ items: [{ path, description, signature }], remaining, next }")
      expect(initial.text.length).toBeLessThan(900)

      // New namespaces are named without signatures too.
      const added = yield* readUpdate(
        CodeModeInstructions.make(
          { tools: [...inventory.tools, namespace("notes", "Keep notes.", [tool("notes.echo", "Echo")])] },
          { compact: true },
        ),
        initial,
      )
      expect(added.text).toBe(
        "The Code Mode tool catalog has changed.\n\nNew tools are available:\n- notes (1 tool) // Keep notes.",
      )
    }),
  )
})
