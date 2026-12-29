import { expect, test } from "bun:test"
import { createApp } from "./app"
import { startWorker } from "./worker"

test("app logs not-found paths", () => {
  const app = createApp()
  expect(app.handle("/")).toBe("home")
  expect(app.handle("/nope")).toBe("404")
  expect(app.logger.lines).toContain("[warn] shop: not found: /nope")
})

test("worker logs failures", () => {
  const worker = startWorker()
  expect(worker.process({ id: 1, fail: true })).toBe(false)
  expect(worker.logger.lines).toContain("[error] shop-worker: job 1 failed")
})
