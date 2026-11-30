import { describe, expect, test } from "bun:test"
import { SessionTitle } from "@opencode/core/session/title"
import { SessionSystemPrompt } from "@opencode/core/session/system-prompt"

describe("shiftcode local titles", () => {
  test("uses the first non-empty line", () => {
    expect(SessionTitle.localTitle("\n\n  fix the failing test in inventory.py\nthen add tests")).toBe(
      "Fix the failing test in inventory.py",
    )
  })

  test("cuts long lines at a word boundary", () => {
    const title = SessionTitle.localTitle(
      "Fix the failing test in test_inventory.py and then add a function most_valuable to inventory.py",
    )
    expect(title).toBe("Fix the failing test in test_inventory.py and then add a…")
    expect(title!.length).toBeLessThanOrEqual(61)
  })

  test("returns nothing for blank input", () => {
    expect(SessionTitle.localTitle(" \n\t")).toBeUndefined()
  })
})

describe("shiftcode system prompt", () => {
  test("stays small with the default tools", () => {
    const prompt = SessionSystemPrompt.make(["edit", "glob", "grep", "question", "read", "shell", "webfetch", "write"])
    expect(prompt).not.toContain("${OPENCODE_TOOL_GUIDANCE}")
    expect(prompt.length).toBeLessThan(1_200)
  })
})
