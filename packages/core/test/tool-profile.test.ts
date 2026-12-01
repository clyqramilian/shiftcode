import { describe, expect, test } from "bun:test"
import {
  AssistantMessage,
  Message,
  ToolCallPart,
  ToolDefinition,
  ToolMessage,
  ToolResultPart,
} from "@opencode/ai/effect"
import { SessionSystemPrompt } from "@opencode/core/session/system-prompt"
import { ToolProfile } from "@opencode/core/tool/profile"
import { EditTool } from "@opencode/core/tool/plugin/edit"
import { GrepTool } from "@opencode/core/tool/plugin/grep"
import { ReadTool } from "@opencode/core/tool/plugin/read"
import { ShellTool } from "@opencode/core/tool/plugin/shell"
import { SubagentTool } from "@opencode/core/tool/plugin/subagent"
import { WriteTool } from "@opencode/core/tool/plugin/write"

const qwen = ToolProfile.get("qwen")!

const edit = ToolDefinition.make({
  name: "edit",
  description: "Replace oldString with newString",
  inputSchema: {
    type: "object",
    properties: { path: { type: "string" }, oldString: { type: "string" }, newString: { type: "string" } },
    required: ["path", "oldString", "newString"],
  },
})

describe("ToolProfile", () => {
  test("opencode is the default and maps nothing", () => {
    expect(ToolProfile.get(undefined)).toBeUndefined()
    expect(ToolProfile.get("opencode")).toBeUndefined()
    expect(ToolProfile.name(undefined, "read")).toBe("read")
  })

  test("gives each core tool Qwen Code's parameter names", () => {
    // Qwen Code's parameters for the same tools (packages/core/src/tools in QwenLM/qwen-code), checked against
    // opencode's real input schemas so a renamed opencode parameter fails here instead of silently passing through.
    const cases = [
      [ReadTool.name, Object.keys(ReadTool.Input.fields), "read_file", ["file_path", "offset", "limit"]],
      [WriteTool.name, Object.keys(WriteTool.Input.fields), "write_file", ["file_path", "content"]],
      [
        EditTool.name,
        Object.keys(EditTool.Input.fields),
        "edit",
        ["file_path", "old_string", "new_string", "replace_all"],
      ],
      [
        ShellTool.name,
        Object.keys(ShellTool.Input.fields),
        "run_shell_command",
        ["command", "directory", "is_background", "timeout"],
      ],
      [GrepTool.name, Object.keys(GrepTool.Input.fields), "grep_search", ["pattern", "path", "glob", "limit"]],
      [SubagentTool.name, Object.keys(SubagentTool.Input.fields), "agent", ["subagent_type", "description", "prompt"]],
    ] as const
    for (const [tool, keys, name, params] of cases) {
      const [definition] = ToolProfile.definitions(qwen, [
        ToolDefinition.make({
          name: tool,
          description: "",
          inputSchema: { type: "object", properties: Object.fromEntries(keys.map((key) => [key, {}])) },
        }),
      ])
      expect(definition!.name).toBe(name)
      expect(Object.keys(definition!.inputSchema.properties ?? {})).toEqual(expect.arrayContaining([...params]))
    }
    expect(ToolProfile.definitions(qwen, [edit])[0]!.inputSchema).toEqual({
      type: "object",
      properties: { file_path: { type: "string" }, old_string: { type: "string" }, new_string: { type: "string" } },
      required: ["file_path", "old_string", "new_string"],
    })
  })

  test("presents definitions under Qwen Code's names and leaves other tools alone", () => {
    const tools = ToolProfile.definitions(qwen, [
      edit,
      ToolDefinition.make({ name: "shell", description: "Run", inputSchema: { type: "object" } }),
      ToolDefinition.make({ name: "glob", description: "Find", inputSchema: { type: "object" } }),
      ToolDefinition.make({ name: "mcp_thing", description: "MCP", inputSchema: { type: "object" } }),
    ])
    expect(tools.map((tool) => tool.name)).toEqual(["edit", "run_shell_command", "glob", "mcp_thing"])
    expect(tools[0]!.description).toContain("old_string")
    expect(tools[0]!.description).not.toContain("oldString")
  })

  test("maps model calls back to opencode and history forward again", () => {
    const fromModel = ToolProfile.fromModel(qwen)
    const call = fromModel({
      type: "tool-call",
      id: "call_1",
      name: "run_shell_command",
      input: { command: "ls", directory: "src", is_background: true, description: "list" },
    })
    // Keys the profile does not know pass through; input repair drops what the tool does not accept.
    expect(call).toEqual({
      type: "tool-call",
      id: "call_1",
      name: "shell",
      input: { command: "ls", workdir: "src", background: true, description: "list" },
    })
    expect(fromModel({ type: "tool-input-start", id: "call_2", name: "read_file" })).toEqual({
      type: "tool-input-start",
      id: "call_2",
      name: "read",
    })
    expect(fromModel({ type: "tool-call", id: "call_3", name: "execute", input: { code: "1" } })).toEqual({
      type: "tool-call",
      id: "call_3",
      name: "execute",
      input: { code: "1" },
    })

    const stored = [
      Message.user("hi"),
      new AssistantMessage({
        role: "assistant",
        content: [ToolCallPart.make({ id: "call_1", name: "shell", input: { command: "ls", workdir: "src" } })],
      }),
      new ToolMessage({
        role: "tool",
        content: [ToolResultPart.make({ id: "call_1", name: "shell", result: "ok" })],
      }),
    ]
    const sent = ToolProfile.messages(qwen, stored)
    expect(sent[0]).toBe(stored[0]!)
    expect(sent[1]!.content[0]).toMatchObject({
      type: "tool-call",
      name: "run_shell_command",
      input: { command: "ls", directory: "src" },
    })
    expect(sent[2]!.content[0]).toMatchObject({ type: "tool-result", name: "run_shell_command" })
    // The same history renders the same way on every request, so the provider's cached prefix keeps matching.
    expect(ToolProfile.messages(qwen, stored)).toEqual(sent)
  })

  test("names tools in the system prompt the way the model sees them", () => {
    const prompt = SessionSystemPrompt.make(["edit", "read", "shell", "write"], (tool) => ToolProfile.name(qwen, tool))
    expect(prompt).toContain("Use edit for targeted changes and write_file only for new files")
  })
})
