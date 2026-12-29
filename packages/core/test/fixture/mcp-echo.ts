import { createMcpHandler, Server } from "@modelcontextprotocol/server"

/** A web-standard MCP server with an `echo` tool or `tools`, for tests that route MCP HTTP through their own fetch. */
export const echoMcpHandler = (tools: ReadonlyArray<string> = ["echo"], instructions?: string) =>
  createMcpHandler(() => {
    const protocol = new Server({ name: "echo", version: "1.0.0" }, { capabilities: { tools: {} }, instructions })
    protocol.setRequestHandler("tools/list", () =>
      Promise.resolve({
        tools: tools.map((name) => ({
          name,
          inputSchema: { type: "object" as const, properties: { task: { type: "string", description: "the task" } } },
        })),
      }),
    )
    protocol.setRequestHandler("tools/call", (request) =>
      Promise.resolve({ content: [{ type: "text" as const, text: `called ${request.params.name}` }] }),
    )
    return protocol
  })
