import path from "path"
import { describe, expect } from "bun:test"
import { App } from "@opencode/core/app"
import { Config } from "@opencode/core/config"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { FileAccess } from "@opencode/core/file-access"
import { FileMutation } from "@opencode/core/file-mutation"
import { FileWrite } from "@opencode/core/file-write"
import { Flag } from "@opencode/core/flag"
import { Formatter } from "@opencode/core/formatter"
import { Location } from "@opencode/core/location"
import { Permission } from "@opencode/core/permission"
import { PermissionPolicy } from "@opencode/core/permission/policy"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { ShiftCodePlugin } from "@opencode/core/plugin/shiftcode"
import { ToolInputRepairPlugin } from "@opencode/core/plugin/tool-input-repair"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { Tool } from "@opencode/core/tool"
import { EditTool } from "@opencode/core/tool/plugin/edit"
import { WriteTool } from "@opencode/core/tool/plugin/write"
import type { Context } from "@opencode/plugin/effect/plugin"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Effect, Layer } from "effect"
import { location } from "./fixture/location"
import { tmpdirScoped } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"
import { permissionLayer } from "./lib/permission"
import { registerToolPlugin, toolIdentity } from "./lib/tool"

const it = testEffect(Layer.succeed(Flag.Overrides, undefined))
const app = App.make({ channel: "shiftcode" })

/** The hooks and file tools in the order and with the registry a ShiftCode build has. */
const plugins = makeLocationNode({
  name: "test/shiftcode-tools",
  layer: Layer.effectDiscard(
    Effect.gen(function* () {
      const hooks = yield* PluginHooks.Service
      const hook: Context["tool"]["hook"] = (name, callback) => hooks.register("tool", name, callback)
      yield* registerToolPlugin(ShiftCodePlugin.Tools as typeof EditTool.Plugin, {}, hook)
      yield* registerToolPlugin(ToolInputRepairPlugin.Plugin, {}, hook)
      yield* registerToolPlugin(EditTool.Plugin)
      yield* registerToolPlugin(WriteTool.Plugin)
    }).pipe(Effect.provideService(App.Service, app)),
  ),
  deps: [Tool.node, PluginHooks.node, FileWrite.node, FileMutation.node, Permission.node, Flag.node],
})

/** Runs calls in a directory holding `a.ts`, and returns each result's text and the file's. */
const withTools = <A, E, R>(
  source: string,
  body: (
    call: (
      name: string,
      input: unknown,
      options?: { policy?: Permission.Ruleset; offered?: ReadonlyArray<string> },
    ) => Effect.Effect<{ text: string; file: string }>,
  ) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const tmp = yield* tmpdirScoped()
    const file = path.join(tmp.path, "a.ts")
    yield* Effect.gen(function* () {
      const registry = yield* Tool.Service
      yield* body((name, input, options) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => Bun.write(file, source))
          const snapshot = yield* registry.snapshot(
            options?.policy ? PermissionPolicy.fromRules(options.policy) : undefined,
          )
          const offered = snapshot.definitions.filter((tool) => options?.offered?.includes(tool.name) ?? true)
          const text = yield* snapshot
            .execute({
              sessionID: Session.ID.make("ses_shiftcode_tools"),
              ...toolIdentity,
              call: { type: "tool-call", id: "call-1", name, input },
              definitions: new Map(offered.map((tool) => [tool.name, tool])),
            })
            .pipe(
              Effect.map((result) => result.content.map((item) => (item.type === "text" ? item.text : "")).join("\n")),
              Effect.catch((error) => Effect.succeed(`failed: ${error.message}`)),
            )
          return { text, file: yield* Effect.promise(() => Bun.file(file).text()) }
        }),
      )
    }).pipe(
      Effect.provide(
        AppNodeBuilder.build(LayerNode.group([Tool.node, FileAccess.node, plugins]), [
          App.node.replace(App.layer(app)),
          Location.node.replace(
            Layer.succeed(Location.Service, Location.Service.of(location({ directory: AbsolutePath.make(tmp.path) }))),
          ),
          Formatter.node.replace(Layer.mock(Formatter.Service, { file: () => Effect.succeed(false) })),
          Permission.node.replace(permissionLayer({ allows: () => Effect.succeed(true), assert: () => Effect.void })),
          Config.node.replace(Config.testLayer()),
        ]),
      ),
    )
  })

const change = { file_path: "a.ts", old_string: "one", new_string: "two" }

describe("another harness's tool name", () => {
  it.live("runs the tool it means, and answers as that tool does", () =>
    withTools("one\n", (call) =>
      Effect.gen(function* () {
        for (const name of ["edit", "Edit", "str_replace", "search_replace"]) {
          const result = yield* call(name, change)
          expect(result.file, name).toBe("two\n")
          expect(result.text, name).toContain("-one\n+two")
        }
      }),
    ),
  )

  it.live("never reaches a tool that the agent isn't offered or that a rule denies", () =>
    withTools("one\n", (call) =>
      Effect.gen(function* () {
        const hidden = yield* call("str_replace", change, { offered: ["write"] })
        expect(hidden).toEqual({
          text: "failed: Tool is not available for this request: edit. Available tools: write.",
          file: "one\n",
        })
        const denied = yield* call("Edit", change, { policy: [{ action: "edit", resource: "*", effect: "deny" }] })
        expect(denied.file).toBe("one\n")
        expect(denied.text).toStartWith("failed: No tool named")
      }),
    ),
  )

  it.live("that means no tool is answered with the names of those offered", () =>
    withTools("one\n", (call) =>
      Effect.gen(function* () {
        expect((yield* call("multi_edit", {}, { offered: ["edit", "write"] })).text).toBe(
          'failed: No tool named "multi_edit" is currently available. Please use a tool from the available tool list. Available tools: edit, write.',
        )
      }),
    ),
  )
})

describe("edit", () => {
  const source = "function a() {\n  return 1\n}\n\n5: five\n"

  it.live("says when oldString has read's line numbers, and changes nothing", () =>
    withTools(source, (call) =>
      Effect.gen(function* () {
        const edit = (oldString: string, newString = "x") => call("edit", { path: "a.ts", oldString, newString })
        for (const oldString of ["2:   return 1\n3: }", "3: }\n4: \n", "2:   return 1", "12:   return 1\n13: }"]) {
          const result = yield* edit(oldString)
          expect(result.file, oldString).toBe(source)
          expect(result.text, oldString).toContain("Could not find oldString")
          expect(result.text, oldString).toContain("line numbers read puts before each line")
        }
        // Text that is in the file as written needs no help.
        expect((yield* edit("5: five", "6: six")).file).toBe(source.replace("5: five", "6: six"))
        expect((yield* edit("  return 1", "200: OK\n404: Missing")).file).toContain("200: OK\n404: Missing\n}")
      }),
    ),
  )

  it.live("never takes a number of the text itself for a line number", () =>
    Effect.forEach(
      [
        { source: "ports:\n  8080: web\n", oldString: "443: web", newString: "443: api" },
        { source: "404: Not Found\n", oldString: "403: Not Found", newString: "403: Forbidden" },
        { source: "1: a\nba\nca\n", oldString: "7: a", newString: "7: b", replaceAll: true },
        { source, oldString: "2:   return 1\n}", newString: "x" },
        { source, oldString: "2:   return 1\n9: }", newString: "x" },
        { source: "8080: web\napi\n", oldString: "443: web\n444: api", newString: "443: api\n444: web" },
        { source, oldString: "4: ", newString: "x" },
      ],
      ({ source, ...input }) =>
        withTools(source, (call) =>
          Effect.gen(function* () {
            const result = yield* call("edit", { path: "a.ts", ...input })
            expect(result.file, input.oldString).toBe(source)
            expect(result.text, input.oldString).toContain("Could not find oldString")
            expect(result.text, input.oldString).not.toContain("line numbers read")
          }),
        ),
    ),
  )

  it.live("says when oldString was escaped twice, and changes nothing", () =>
    withTools('const a = "x"\nconst b = 1\n', (call) =>
      Effect.gen(function* () {
        for (const oldString of ['const a = \\"x\\"', 'const a = "x"\\nconst b = 1']) {
          const result = yield* call("edit", { path: "a.ts", oldString, newString: "y" })
          expect(result.file).toBe('const a = "x"\nconst b = 1\n')
          expect(result.text).toContain("backslash escapes")
        }
        expect((yield* call("edit", { path: "a.ts", oldString: "nothing\\nhere", newString: "y" })).text).not.toContain(
          "backslash escapes",
        )
      }),
    ),
  )
})
