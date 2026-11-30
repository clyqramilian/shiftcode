import { expect, test } from "bun:test"
import { Effect } from "effect"
import { LLMEvent } from "@opencode/ai/effect"
import { Event } from "@opencode/schema/event"
import type { Bus } from "@opencode/core/bus"
import { Agent } from "@opencode/core/agent"
import { Model } from "@opencode/core/model"
import { Provider } from "@opencode/core/provider"
import { Session } from "@opencode/core/session"
import { SessionEvent } from "@opencode/core/session/event"
import { SessionMessage } from "@opencode/core/session/message"
import { createLLMEventPublisher } from "@opencode/core/session/runner/publish-llm-event"

const sessionID = Session.ID.make("ses_prompt_progress_test")
const assistantMessageID = SessionMessage.ID.create()

const capture = () => {
  const published: Array<{ readonly type: string; readonly data: unknown }> = []
  const bus: Pick<Bus.Interface, "publish"> = {
    publish: (definition, data) =>
      Effect.sync(() => {
        published.push({ type: definition.type, data })
        return { id: Event.ID.create(), type: definition.type, data } as Event.Payload<typeof definition>
      }),
  }
  const publisher = createLLMEventPublisher(bus, {
    sessionID,
    agent: Agent.ID.make("build"),
    model: { id: Model.ID.make("model"), providerID: Provider.ID.make("moeshift") },
    providerMetadataKey: "openai",
    started: 0,
    assistantMessageID,
  })
  return { published, publisher }
}

const progress = (processed: number, timeMs: number) =>
  LLMEvent.promptProgress({ total: 9000, cache: 3000, processed, timeMs })

test("prompt progress is published live until the first output token, without starting the step", async () => {
  const { published, publisher } = capture()
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* publisher.publish(progress(3000, 0))
      yield* publisher.publish(progress(6000, 21_000.4))
      expect(publisher.hasStarted()).toBe(false)
      yield* publisher.publish(LLMEvent.stepStart({ index: 0 }))
      yield* publisher.publish(LLMEvent.textStart({ id: "text-0" }))
      // Servers may repeat progress alongside output; it no longer means anything then.
      yield* publisher.publish(progress(9000, 42_000))
    }),
  )

  const updates = published.filter((event) => event.type === SessionEvent.Step.Progress.type)
  expect(updates.map((event) => event.data)).toEqual([
    { sessionID, assistantMessageID, total: 9000, cache: 3000, processed: 3000, time: 0 },
    { sessionID, assistantMessageID, total: 9000, cache: 3000, processed: 6000, time: 21_000 },
  ])
  expect(SessionEvent.Step.Progress.durable).toBeUndefined()
  expect(published.findIndex((event) => event.type === SessionEvent.Step.Started.type)).toBe(2)
})
