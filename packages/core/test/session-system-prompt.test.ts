import { expect, test } from "bun:test"
import { SessionSystemPrompt } from "@opencode/core/session/system-prompt"

test("renders the default system prompt instructions", () => {
  const prompt = SessionSystemPrompt.make(["edit", "read", "shell", "write"])
  expect(prompt).not.toContain("${OPENCODE_TOOL_GUIDANCE}")
  expect(prompt).toContain("Use edit for targeted changes")
  expect(prompt).toContain("use the shell for everything else")
})

test("leaves out guidance for tools that are not offered", () => {
  const prompt = SessionSystemPrompt.make(["read"])
  expect(prompt).not.toContain("Use edit")
  expect(prompt).not.toContain("use the shell for everything else")
})
