import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { useData } from "../../context/data"
import { promptProgressText, type PromptReading } from "../../util/prompt-progress"

/**
 * shiftcode: how far the session's local server has read the prompt, as status text, while it reads. A long uncached
 * read takes minutes before the first token, so this replaces a bare spinner with tokens read, percent and time left.
 * It clears when output starts or the step or execution ends. Ticks once a second so the time left counts down
 * between updates, which arrive about every 3,000 tokens.
 */
export function usePromptProgress(sessionID: () => string | undefined) {
  const data = useData()
  const [reading, setReading] = createSignal<PromptReading & { readonly sessionID: string }>()
  const [now, setNow] = createSignal(Date.now())
  const clear = (event: { readonly data: { readonly sessionID: string } }) => {
    if (event.data.sessionID === reading()?.sessionID) setReading(undefined)
  }
  const subscriptions = [
    data.on("session.step.progress", (event) => {
      if (event.data.sessionID !== sessionID()) return
      const received = Date.now()
      setNow(received)
      setReading({ ...event.data, received })
    }),
    data.on("session.step.first-token", clear),
    data.on("session.step.ended", clear),
    data.on("session.step.failed", clear),
    data.on("session.execution.succeeded", clear),
    data.on("session.execution.failed", clear),
    data.on("session.execution.interrupted", clear),
  ]
  onCleanup(() => subscriptions.forEach((unsubscribe) => unsubscribe()))
  const active = createMemo(() => reading() !== undefined)
  createEffect(() => {
    if (!active()) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    onCleanup(() => clearInterval(timer))
  })
  const current = () => {
    const value = reading()
    return value?.sessionID === sessionID() ? value : undefined
  }
  return {
    active: () => current() !== undefined,
    /** The longest progress text that fits in `width` cells. */
    text: (width: number) => {
      const value = current()
      return value && promptProgressText(value, now(), width)
    },
  }
}
