import { expect, test } from "bun:test"
import { createApp } from "./src/app"
import { Level, parseLevel } from "./src/level"
import { Logger } from "./src/logger"
import { startWorker } from "./src/worker"

test("levels are ordered", () => {
  expect(Level.Debug < Level.Info).toBe(true)
  expect(Level.Info < Level.Warn).toBe(true)
  expect(Level.Warn < Level.Error).toBe(true)
})

test("parseLevel", () => {
  expect(parseLevel("debug")).toBe(Level.Debug)
  expect(parseLevel("INFO")).toBe(Level.Info)
  expect(parseLevel("Warn")).toBe(Level.Warn)
  expect(parseLevel("warning")).toBe(Level.Warn)
  expect(parseLevel("error")).toBe(Level.Error)
  expect(() => parseLevel("verbose")).toThrow()
  expect(() => parseLevel("")).toThrow()
})

test("logger drops messages below its level", () => {
  const logger = new Logger("svc", Level.Warn)
  logger.debug("a")
  logger.info("b")
  logger.warn("c")
  logger.error("d")
  expect(logger.lines).toEqual(["[warn] svc: c", "[error] svc: d"])
})

test("logger defaults to info", () => {
  const logger = new Logger("svc")
  logger.debug("a")
  logger.info("b")
  expect(logger.lines).toEqual(["[info] svc: b"])
})

test("app uses the configured level", () => {
  const quiet = createApp({ name: "shop", logLevel: "ERROR" })
  quiet.handle("/nope")
  expect(quiet.logger.lines).toEqual([])
  const chatty = createApp({ name: "shop", logLevel: "debug" })
  chatty.handle("/x")
  expect(chatty.logger.lines).toEqual(["[debug] shop: request /x", "[warn] shop: not found: /x"])
  const app = createApp()
  app.handle("/")
  app.handle("/nope")
  expect(app.logger.lines).toEqual(["[warn] shop: not found: /nope"])
  expect(() => createApp({ name: "shop", logLevel: "loud" })).toThrow()
})

test("worker uses its own level when set", () => {
  const worker = startWorker({ name: "shop", logLevel: "debug", workerLogLevel: "warning" })
  worker.process({ id: 1 })
  worker.process({ id: 2, fail: true })
  expect(worker.logger.lines).toEqual(["[error] shop-worker: job 2 failed"])
  const verbose = startWorker({ name: "shop", logLevel: "Debug" })
  verbose.process({ id: 3 })
  expect(verbose.logger.lines).toEqual([
    "[info] shop-worker: worker started",
    "[debug] shop-worker: job 3 picked up",
    "[info] shop-worker: job 3 done",
  ])
})
