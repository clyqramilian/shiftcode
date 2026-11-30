import { expect, test } from "bun:test"
import { takeDraft } from "../src/component/prompt/draft-stash"
import type { Config } from "../src/config"
import { createAppFixture } from "./fixture/app"
import { agent, model, session } from "./fixture/local"
import { directory, json } from "./fixture/tui-client"

// shiftcode: the prompt footer shows a local server's prompt progress while the session runs, until output starts.
async function runningSession(config?: Config.Info) {
  takeDraft(undefined)
  const sessionID = `ses_progress_${crypto.randomUUID()}`
  const setup = await createAppFixture({
    args: { sessionID },
    config,
    fetch: async (url) => {
      const location = { directory }
      if (url.pathname === "/api/agent") return json({ location, data: [agent("build")] })
      if (url.pathname === "/api/model") return json({ location, data: [model("Progress Model")] })
      if (url.pathname === `/api/session/${sessionID}`) return json({ data: session(sessionID) })
      if (url.pathname.endsWith("/message") || url.pathname.endsWith("/inbox")) return json({ data: [], cursor: {} })
    },
  })
  await setup.ready
  await setup.waitForFrame((frame) => frame.includes("Progress Model"))
  const emit = (type: "session.execution.started" | "session.step.first-token", id: string) =>
    setup.events.emit({
      id,
      created: 1,
      type,
      location: { directory },
      data: { sessionID, assistantMessageID: "msg_assistant" },
    } as Parameters<typeof setup.events.emit>[0])
  const progress = (processed: number, time: number) =>
    setup.events.emit({
      id: `evt_progress_${processed}`,
      created: 1,
      type: "session.step.progress",
      location: { directory },
      data: { sessionID, assistantMessageID: "msg_assistant", total: 48_000, cache: 2_000, processed, time },
    })
  emit("session.execution.started", "evt_started")
  await setup.waitForFrame((frame) => frame.includes("interrupt"))
  return { setup, emit, progress }
}

test("shows tokens read, percent and time left while the prompt is read, and clears at the first token", async () => {
  const { setup, emit, progress } = await runningSession()
  await using _ = setup
  progress(2_000, 0)
  await setup.waitForFrame((frame) => frame.includes("Prompt 0/46.0K · 0%"))
  progress(25_000, 165_600)
  const frame = await setup.waitForFrame((frame) => frame.includes("Prompt 23.0K/46.0K · 50%"))
  expect(frame).toMatch(/Prompt 23\.0K\/46\.0K · 50% · 2m 4\ds left/)
  expect(frame).toContain("interrupt")
  emit("session.step.first-token", "evt_first")
  const after = await setup.waitForFrame((frame) => !/Prompt [0-9]/.test(frame))
  expect(after).toContain("interrupt")
})

test("session.prompt_progress: false keeps the plain indicator", async () => {
  const { setup, progress } = await runningSession({ animations: false, session: { prompt_progress: false } })
  await using _ = setup
  progress(25_000, 165_600)
  // Give the update a few frames to show up if it were going to.
  await setup.waitForVisualIdle({ quietFrames: 3 })
  expect(setup.captureCharFrame()).not.toMatch(/Prompt [0-9]/)
})
