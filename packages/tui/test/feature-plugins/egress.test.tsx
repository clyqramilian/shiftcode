/** @jsxImportSource @opentui/solid */
import type { EgressEntry } from "@opencode/client"
import { testRender } from "@opentui/solid"
import { describe, expect, test } from "bun:test"
import { onMount } from "solid-js"
import { ConfigProvider } from "../../src/config"
import { Keymap } from "../../src/context/keymap"
import { ThemeProvider } from "../../src/context/theme"
import { EgressDialog, egressLabel } from "../../src/feature-plugins/prompt/egress"
import { DialogProvider, useDialog } from "../../src/ui/dialog"
import { ToastProvider } from "../../src/ui/toast"
import { emptyThemeSource, tmpdir } from "../fixture/fixture"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"

// shiftcode: the egress ledger.

const sessionID = "ses_fixture"
const compaction: EgressEntry = {
  time: 0,
  sessionID,
  host: "opencode.ai",
  scope: "external",
  purpose: "compaction",
  detail: "opencode/big-pickle",
  tokens: 41_200,
}
const search: EgressEntry = { time: 1, sessionID, host: "mcp.exa.ai", scope: "external", purpose: "websearch" }
const lan: EgressEntry = { time: 2, sessionID, host: "mac-studio.local", scope: "lan", purpose: "model" }

describe("egress label", () => {
  test("counts external requests, falls back to LAN, and shows nothing for a local session", () => {
    expect(egressLabel([compaction, lan, search])).toBe("↑ 2 external")
    expect(egressLabel([lan])).toBe("↑ 1 LAN")
    expect(egressLabel([])).toBeUndefined()
  })
})

const render = async (entries: readonly EgressEntry[], width: number, path: string) => {
  function Open() {
    const dialog = useDialog()
    onMount(() => dialog.replace(() => <EgressDialog entries={() => entries} />))
    return null
  }
  return testRender(
    () => (
      <TestTuiContexts directory={path} paths={{ state: path, home: path }}>
        <ConfigProvider config={createTuiResolvedConfig()}>
          <ThemeProvider mode="dark" source={emptyThemeSource}>
            <Keymap.Provider>
              <ToastProvider>
                <DialogProvider>
                  <Open />
                </DialogProvider>
              </ToastProvider>
            </Keymap.Provider>
          </ThemeProvider>
        </ConfigProvider>
      </TestTuiContexts>
    ),
    { width, height: 30, kittyKeyboard: true },
  )
}

test.each([100, 44])("lists hosts, purposes and sizes at width %d", async (width) => {
  await using temporary = await tmpdir()
  const app = await render([compaction, lan, search], width, temporary.path)
  try {
    await app.renderOnce()
    const frame = app.captureCharFrame()
    expect(frame).toContain("Sent off this machine")
    expect(frame).toContain("compaction")
    expect(frame).toContain("opencode.ai")
    expect(frame).toContain("opencode/big-pickle")
    expect(frame).toContain("~41.2K")
    expect(frame).toContain("mac-studio.local")
    expect(frame).toContain("local network")
    expect(frame).toContain("web search")
  } finally {
    app.renderer.destroy()
  }
})

test("says so when nothing left the machine", async () => {
  await using temporary = await tmpdir()
  const app = await render([], 80, temporary.path)
  try {
    await app.renderOnce()
    expect(app.captureCharFrame()).toContain("Nothing in this session has left the machine.")
  } finally {
    app.renderer.destroy()
  }
})
