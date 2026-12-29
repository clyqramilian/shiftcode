import { describe, expect, test } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { Model } from "@opencode/core/model"
import { Provider } from "@opencode/core/provider"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionStuck } from "@opencode/core/session/stuck"
import { DateTime } from "effect"

const at = DateTime.makeUnsafe(0)

const user = (text: string) =>
  SessionMessage.User.make({ id: SessionMessage.ID.create(), type: "user", text, time: { created: at } })

const note = (mark: SessionStuck.Mark) =>
  SessionMessage.Synthetic.make({
    id: SessionMessage.ID.create(),
    type: "synthetic",
    text: "note",
    metadata: SessionStuck.metadata(mark),
    time: { created: at },
  })

type Tool = Extract<SessionMessage.AssistantContent, { type: "tool" }>

/** One model step: the tool calls it made, and the files its snapshot saw change. */
const step = (tools: ReadonlyArray<Tool>, files?: ReadonlyArray<string>) =>
  SessionMessage.Assistant.make({
    id: SessionMessage.ID.create(),
    type: "assistant",
    agent: Agent.ID.make("build"),
    model: Model.Ref.make({ id: Model.ID.make("qwen"), providerID: Provider.ID.make("moeshift") }),
    content: tools,
    ...(files ? { snapshot: { files: files.map((file) => file as never) } } : {}),
    time: { created: at },
  })

const completed = (
  name: string,
  input: Record<string, unknown>,
  text: string,
  metadata?: Record<string, number>,
): Tool => ({
  type: "tool",
  id: crypto.randomUUID(),
  name,
  state: { status: "completed", input, content: [{ type: "text", text }], ...(metadata ? { metadata } : {}) },
  time: { created: at },
})

const failed = (name: string, input: Record<string, unknown>, message: string, type = "tool.execution"): Tool => ({
  type: "tool",
  id: crypto.randomUUID(),
  name,
  state: { status: "error", input, error: { type, message } },
  time: { created: at },
})

const shell = (command: string, exit: number, output: string) => completed("shell", { command }, output, { exit })
const read = (path: string, text = `1: contents of ${path}`) => completed("read", { path }, text)
const edited = (path: string) => completed("edit", { path, oldString: "a", newString: "b" }, `Edited ${path}`)
const missed = (path: string, oldString = "return a + b") =>
  failed(
    "edit",
    { path, oldString, newString: "return a - b" },
    `Could not find oldString in ${path}. It must match exactly, including whitespace and indentation.`,
  )
const grep = (pattern: string, text = "no matches") => completed("grep", { pattern }, text)

const failure = (ms: number, received = 4) =>
  [
    "bun test v1.4.4",
    "",
    "src/sum.test.ts:",
    "error: expect(received).toBe(expected)",
    "",
    "Expected: 3",
    `Received: ${received}`,
    "",
    `(fail) sum > adds two numbers [${ms}.12ms]`,
    "",
    " 0 pass",
    " 1 fail",
    `Ran 1 test across 1 file. [${ms * 3}.00ms]`,
  ].join("\n")

const passing = "bun test v1.4.4\n\n 1 pass\n 0 fail\nRan 1 test across 1 file. [21.00ms]"

describe("stuck detector", () => {
  test("the same test failing three times with the same output, timings aside, nudges", () => {
    const verdict = SessionStuck.detect([
      user("Fix the failing sum test"),
      step([read("src/sum.ts")]),
      step([shell("bun test", 1, failure(12))]),
      step([edited("src/sum.ts")], ["src/sum.ts"]),
      step([shell("bun test", 1, failure(9))]),
      step([edited("src/sum.ts")], ["src/sum.ts"]),
      step([shell("bun test", 1, failure(15))]),
    ])
    expect(verdict?.level).toBe("nudge")
    expect(verdict?.signal).toMatchObject({ kind: "command_failure", count: 3, subject: "bun test" })
  })

  test("a TDD loop whose test output changes each run does not trigger", () => {
    const messages = [
      user("Make sum handle negatives, test first"),
      step([edited("src/sum.test.ts")], ["src/sum.test.ts"]),
      step([shell("bun test", 1, failure(12, 4))]),
      step([edited("src/sum.ts")], ["src/sum.ts"]),
      step([shell("bun test", 1, failure(11, 5))]),
      step([edited("src/sum.ts")], ["src/sum.ts"]),
      step([shell("bun test", 1, failure(13, 2))]),
      step([edited("src/sum.ts")], ["src/sum.ts"]),
      step([shell("bun test", 0, passing)]),
      step([edited("src/sum.test.ts")], ["src/sum.test.ts"]),
      step([shell("bun test", 0, passing)]),
      step([shell("bun test", 0, passing)]),
    ]
    // The detector runs before every step, so no point in the loop may trigger.
    expect(messages.map((_, index) => SessionStuck.detect(messages.slice(0, index + 1)))).toEqual(
      messages.map(() => undefined),
    )
  })

  test("a failing streak that ends in a passing run does not trigger", () => {
    expect(
      SessionStuck.detect([
        user("Fix the test"),
        step([shell("bun test", 1, failure(12))]),
        step([shell("bun test", 1, failure(12))]),
        step([edited("src/sum.ts")], ["src/sum.ts"]),
        step([shell("bun test", 1, failure(12))]),
        step([edited("src/sum.ts")], ["src/sum.ts"]),
        step([shell("bun test", 0, passing)]),
      ]),
    ).toBeUndefined()
  })

  test("different failing commands are counted separately", () => {
    expect(
      SessionStuck.detect([
        user("Get the build green"),
        step([shell("bun test", 1, failure(12))]),
        step([shell("bun run build", 1, "error TS2322: Type 'string' is not assignable to type 'number'.")]),
        step([shell("bun test", 1, failure(12))]),
        step([shell("bun run lint", 1, "1 problem")]),
      ]),
    ).toBeUndefined()
  })

  test("three missed edits on one file nudge, and a successful edit in between resets the count", () => {
    const verdict = SessionStuck.detect([
      user("Change sum to subtract"),
      step([missed("src/sum.ts")]),
      step([missed("src/sum.ts", "return a+b")]),
      step([read("src/other.ts")]),
      step([missed("src/sum.ts", "  return a + b;")]),
    ])
    expect(verdict?.signal).toMatchObject({ kind: "edit_miss", count: 3, subject: "src/sum.ts" })

    expect(
      SessionStuck.detect([
        user("Change sum to subtract"),
        step([missed("src/sum.ts")]),
        step([missed("src/sum.ts", "return a+b")]),
        step([edited("src/sum.ts")], ["src/sum.ts"]),
        step([missed("src/sum.ts", "  return a + b;")]),
        step([missed("src/util.ts")]),
      ]),
    ).toBeUndefined()
  })

  test("patch verification failures count as edit misses for the files they update", () => {
    const patch = (text: string) =>
      failed(
        "patch",
        { patchText: `*** Begin Patch\n*** Update File: src/sum.ts\n@@\n-${text}\n+return a - b\n*** End Patch` },
        "patch verification failed: Failed to find expected lines in src/sum.ts",
      )
    const verdict = SessionStuck.detect([
      user("Change sum"),
      step([patch("return a + b")]),
      step([patch("return a+b")]),
      step([missed("src/sum.ts")]),
    ])
    expect(verdict?.signal).toMatchObject({ kind: "edit_miss", subject: "src/sum.ts" })
  })

  test("the same call with the same result three times nudges", () => {
    const verdict = SessionStuck.detect([
      user("Where is the config loaded?"),
      step([read("src/config.ts")]),
      step([grep("loadConfig", "src/config.ts:12")]),
      step([read("src/config.ts")]),
      step([read("src/config.ts")]),
    ])
    expect(verdict?.signal).toMatchObject({ kind: "repeat", count: 3, subject: "read src/config.ts" })
  })

  test("rereading a file after it changed is not a repeat", () => {
    expect(
      SessionStuck.detect([
        user("Refactor"),
        step([read("src/a.ts", "1: v1")]),
        step([edited("src/a.ts")], ["src/a.ts"]),
        step([read("src/a.ts", "1: v2")]),
        step([edited("src/a.ts")], ["src/a.ts"]),
        step([read("src/a.ts", "1: v3")]),
      ]),
    ).toBeUndefined()
  })

  test("calls cut off by the output limit or stopped by the user are not a loop", () => {
    const cut = (type: string) => failed("echo", { text: "partial" }, "The tool call was not completed", type)
    expect(
      SessionStuck.detect([
        user("Write it all"),
        ...Array.from({ length: 3 }, () => step([cut("tool.input-incomplete")])),
        ...Array.from({ length: 3 }, () => step([cut("aborted")])),
      ]),
    ).toBeUndefined()
    // Malformed arguments are the model's own doing, and repeating them is a loop.
    expect(
      SessionStuck.detect([user("Write it"), ...Array.from({ length: 3 }, () => step([cut("tool.input-json")]))])
        ?.signal.kind,
    ).toBe("repeat")
  })

  test("many steps without a file change and with failures nudge; plain exploration does not", () => {
    const exploring = Array.from({ length: 14 }, (_, index) => step([read(`src/file${index}.ts`)]))
    expect(SessionStuck.detect([user("Explain how sessions are stored"), ...exploring])).toBeUndefined()

    const flailing = Array.from({ length: 12 }, (_, index) =>
      step([
        index % 4 === 0
          ? shell(`bun test --filter case${index}`, 1, `case${index} failed`)
          : grep(`pattern${index}`, `match ${index}`),
      ]),
    )
    const verdict = SessionStuck.detect([user("Why does the login test fail?"), ...flailing])
    expect(verdict?.signal).toMatchObject({ kind: "idle", count: 12 })
  })

  test("a long investigation that meets missing files, empty searches and a few errors is not a stall", () => {
    const steps = Array.from({ length: 30 }, (_, index) => {
      if (index % 5 === 0) return step([shell(`rg "a|b${index}" src 2>&1`, 1, "(no output)")])
      if (index % 5 === 1) return step([failed("read", { path: `src/${index}.ts` }, "File not found")])
      if (index % 10 === 2) return step([shell(`cat notes${index}`, 1, `cat: notes${index}: No such file`)])
      return step([read(`src/file${index}.ts`)])
    })
    expect(SessionStuck.detect([user("Explain how sessions are stored"), ...steps])).toBeUndefined()
  })

  test("delegating work and waiting for it is not a stall, even after local failures", () => {
    const failures = Array.from({ length: 3 }, (_, index) =>
      step([shell(`trex run ${index}`, 127, `not found ${index}`)]),
    )
    const waiting = Array.from({ length: 6 }, () => [
      step([completed("t3-code-0f3a_task_status", { taskId: "task_1" }, "running")]),
      step([shell("sleep 15; echo waited", 0, "waited")]),
    ]).flat()
    expect(
      SessionStuck.detect([
        user("Delegate this to Trex"),
        ...failures,
        step([completed("t3-code-0f3a_delegate_task", { task: "count files" }, "task_1")]),
        ...waiting,
      ]),
    ).toBeUndefined()
  })

  test("remote calls that keep failing nudge, whether or not they repeat", () => {
    const refused = (task: string) => step([failed("t3-code-0f3a_delegate_task", { task }, `Unauthorized: ${task}`)])
    expect(
      SessionStuck.detect([user("Delegate"), ...Array.from({ length: 12 }, (_, index) => refused(`task ${index}x`))])
        ?.signal.kind,
    ).toBe("idle")
    expect(SessionStuck.detect([user("Delegate"), refused("a"), refused("a"), refused("a")])?.signal.kind).toBe(
      "repeat",
    )
    const status = () => step([failed("t3-code-0f3a_task_status", { taskId: "gone" }, "No such task")])
    expect(SessionStuck.detect([user("Wait"), status(), status(), status()])?.signal.kind).toBe("repeat")
  })

  test("bookkeeping between failures does not hide a stall", () => {
    const steps = Array.from({ length: 12 }, (_, index) =>
      step([
        index % 4 === 3
          ? completed("todowrite", { todos: [index] }, `saved ${index}`)
          : shell(`curl -H "Authorization: ${index}" localhost`, 22, `401 for ${index}`),
      ]),
    )
    expect(SessionStuck.detect([user("Delegate this to Trex"), ...steps])?.signal).toMatchObject({
      kind: "idle",
      count: 12,
    })
  })

  test("a nudge restarts the count, and the loop going on at half the threshold tells the model to stop", () => {
    const before = [
      user("Fix the failing sum test"),
      step([shell("bun test", 1, failure(12))]),
      step([shell("bun test", 1, failure(13))]),
      step([shell("bun test", 1, failure(14))]),
      note("nudge"),
    ]
    expect(SessionStuck.detect(before)).toBeUndefined()
    expect(SessionStuck.detect([...before, step([shell("bun test", 1, failure(12))])])).toBeUndefined()
    const verdict = SessionStuck.detect([
      ...before,
      step([shell("bun test", 1, failure(12))]),
      step([edited("src/sum.ts")], ["src/sum.ts"]),
      step([shell("bun test", 1, failure(10))]),
    ])
    expect(verdict).toMatchObject({ level: "stop", signal: { kind: "command_failure", count: 2 } })
  })

  test("after it was told to stop, the full thresholds apply again", () => {
    const answered = [
      user("Fix it"),
      ...Array.from({ length: 3 }, () => step([shell("bun test", 1, failure(12))])),
      note("nudge"),
      ...Array.from({ length: 2 }, () => step([shell("bun test", 1, failure(12))])),
      note("stop"),
    ]
    expect(SessionStuck.detect([...answered, step([shell("bun test", 1, failure(12))])])).toBeUndefined()
    expect(
      SessionStuck.detect([...answered, ...Array.from({ length: 3 }, () => step([shell("bun test", 1, failure(12))]))])
        ?.level,
    ).toBe("nudge")
  })

  test("a new user message starts a fresh count", () => {
    expect(
      SessionStuck.detect([
        user("Fix it"),
        ...Array.from({ length: 3 }, () => step([shell("bun test", 1, failure(12))])),
        note("nudge"),
        user("Try checking the fixture file"),
        step([shell("bun test", 1, failure(12))]),
        step([shell("bun test", 1, failure(12))]),
      ]),
    ).toBeUndefined()
  })

  test("thresholds are configurable", () => {
    const messages = [user("Fix it"), ...Array.from({ length: 3 }, () => step([shell("bun test", 1, failure(12))]))]
    expect(SessionStuck.detect(messages, { ...SessionStuck.DEFAULTS, command_failures: 4, repeat: 4 })).toBeUndefined()
    expect(
      SessionStuck.detect(messages.slice(0, 3), { ...SessionStuck.DEFAULTS, command_failures: 2 })?.signal.kind,
    ).toBe("command_failure")
  })

  test("normalize drops timings, timestamps, addresses and colors but keeps values", () => {
    expect(
      SessionStuck.normalize("\u001b[31m(fail) adds [1.23ms]\u001b[0m in 0.5s at 2026-12-01T10:00:00Z 0xdeadbeef"),
    ).toBe(SessionStuck.normalize("(fail) adds [9.87ms] in 1.2s at 2026-12-01T11:30:05.123Z 0x1"))
    expect(SessionStuck.normalize("Received: 4")).not.toBe(SessionStuck.normalize("Received: 5"))
  })

  test("both notes name what repeats", () => {
    const messages = [user("Fix it"), ...Array.from({ length: 3 }, () => step([shell("bun test", 1, failure(12))]))]
    const verdict = SessionStuck.detect(messages)!
    expect(SessionStuck.nudge(verdict.signal)).toContain("You've run `bun test` 3 times with the same failure")
    expect(SessionStuck.stop(verdict.signal)).toContain("`bun test` failed 3 times in a row with the same output")
  })
})
