import { describe, expect, test } from "bun:test"
import { ClaudeCodeTool } from "@opencode/core/tool/plugin/claude-code"

describe("claude_code tool", () => {
  test("builds a headless run and a resumed run", () => {
    expect(ClaudeCodeTool.args({ prompt: "fix it" })).toEqual(["-p", "fix it", "--output-format", "json"])
    expect(
      ClaudeCodeTool.args({ prompt: "go on", sessionID: "abc", permissionMode: "acceptEdits", model: "sonnet" }),
    ).toEqual([
      "-p",
      "go on",
      "--output-format",
      "json",
      "--resume",
      "abc",
      "--permission-mode",
      "acceptEdits",
      "--model",
      "sonnet",
    ])
  })

  test("reads Claude Code's JSON result", () => {
    const stdout = JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "pong",
      session_id: "078ab323-f70c-43ba-9691-f52e5e514638",
      num_turns: 1,
      total_cost_usd: 0.0047,
    })
    expect(ClaudeCodeTool.parseResult(`warning\n${stdout}\n`)).toEqual({
      result: "pong",
      sessionID: "078ab323-f70c-43ba-9691-f52e5e514638",
      isError: false,
      cost: 0.0047,
      turns: 1,
    })
    expect(ClaudeCodeTool.parseResult("")).toBeUndefined()
  })
})
