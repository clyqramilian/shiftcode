import { expect, test } from "bun:test"
import { ManualClock } from "@opentui/core/testing"
import { Product } from "@opencode/util/product"
import path from "node:path"
import { DialogIntegration } from "../src/component/dialog-integration"
import { DialogModel } from "../src/component/dialog-model"
import { useToast } from "../src/ui/toast"
import { model, renderLocal } from "./fixture/local"
import { directory, json } from "./fixture/tui-client"

// shiftcode: what the interface says about local models. The identity is a build flag, so this file runs itself again
// with the flag set. See packages/util/src/product.ts.
const local = (id: string, tools = true) => ({
  ...model(id),
  providerID: "ollama",
  settings: { baseURL: "http://127.0.0.1:11434/v1" },
  capabilities: { input: ["text"], output: ["text"], tools },
  limit: { context: 32_768, output: 4096 },
})

if (!Product.shiftcode)
  test("in a ShiftCode build", async () => {
    const child = Bun.spawn(
      [process.execPath, "test", "--timeout", "30000", "--define", 'SHIFTCODE_APP="shiftcode-test"', import.meta.path],
      { cwd: path.join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe" },
    )
    const [output, code] = await Promise.all([new Response(child.stderr).text(), child.exited])
    expect({ code, output: code === 0 ? "" : output }).toEqual({ code: 0, output: "" })
  })

if (Product.shiftcode) {
  test.each([true, false])("the model picker shows context and missing tools (new designs: %p)", async (designs) => {
    await using setup = await renderLocal({
      config: { experimental: { "new-designs": designs } },
      models: [local("deem-4b", false), local("qwen"), { ...model("cloud"), providerID: "ollama" }],
      fetch: (url) => {
        if (url.pathname === "/api/provider")
          return json({ location: { directory }, data: [{ id: "ollama", name: "Ollama", activation: "enabled" }] })
      },
    })
    setup.dialog.replace(() => <DialogModel />)
    await setup.renderOnce()
    const row = (name: string) =>
      setup
        .captureCharFrame()
        .split("\n")
        .find((line) => line.includes(name))
    expect(row("deem-4b")).toContain("no tools · 32.8K")
    expect(row("qwen")).toContain("32.8K")
    expect(row("qwen")).not.toContain("no tools")
    expect(row("cloud")).not.toContain("K")
  })

  test("the automatic model can call tools", async () => {
    await using setup = await renderLocal({ models: [local("deem-4b", false), local("qwen")] })
    expect(setup.local.model.current()?.modelID).toBe("qwen")
  })

  test("without a model, /connect says how local servers are found", async () => {
    await using setup = await renderLocal({ models: [] })
    expect(setup.local.model.parsed().model).toBe("No model found")
    setup.dialog.replace(() => <DialogIntegration />)
    await setup.renderOnce()
    const frame = setup.captureCharFrame().replaceAll(/\s+/g, " ")
    expect(frame).toContain("Local servers need no connection.")
    expect(frame).toContain("8080 or 8000")
    expect(frame).toContain("shiftcode-test doctor")
  })

  test("says once that the configured model was replaced, after giving it time to appear", async () => {
    const clock = new ManualClock()
    let toast!: ReturnType<typeof useToast>
    await using setup = await renderLocal({
      clock,
      models: [local("qwen")],
      fetch: (url) => {
        if (url.pathname === "/api/config") return json([{ type: "document", info: { model: "ollama/typo" } }])
      },
    })
    const Probe = () => {
      toast = useToast()
      return <box />
    }
    setup.dialog.replace(() => <Probe />)
    clock.advance(4_900)
    expect(toast.currentToast).toBeNull()
    clock.advance(200)
    expect(toast.currentToast?.message).toBe("ollama/typo is not available. Using ollama/qwen instead.")
  })
}
