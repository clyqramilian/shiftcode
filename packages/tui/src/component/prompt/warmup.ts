// shiftcode: prompt warm-up of an existing session from its composer. The server builds and sends the warm-up (see
// `SessionWarmup` in core); this decides when to ask for one.

/** What the server answered: `busy` while another warm-up or a session request runs, `remote` for a remote model. */
export type WarmupResult = { readonly started: boolean; readonly reason?: "busy" | "remote" }

// Typing has paused.
export const DEBOUNCE_MS = 800
// At most one warmup per this long, so a fast typist does not keep the server busy.
export const MIN_INTERVAL_MS = 3_000
// Characters the draft must add past what was last warmed. A short addition is quick to process at send time anyway,
// and hybrid models reuse a warmed draft only past their last checkpoint.
export const MIN_GROWTH = 200

/**
 * Asks for a warm-up when the session becomes idle (opened, or its agent finished) and after typing pauses once the
 * draft has grown by `MIN_GROWTH` characters. Tries again later when the server was busy, and stops for a model the
 * server reported as remote.
 */
export function createWarmupScheduler(send: (draft: string) => Promise<WarmupResult>) {
  let active = false
  let model: string | undefined
  let stoppedFor: string | undefined
  let warmed: string | undefined
  let lastSent = Number.NEGATIVE_INFINITY
  let draft = ""
  let timer: ReturnType<typeof setTimeout> | undefined

  const clear = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }
  const fire = () => {
    timer = undefined
    if (!active || stoppedFor === model) return
    const wait = lastSent + MIN_INTERVAL_MS - Date.now()
    if (wait > 0) {
      timer = setTimeout(fire, wait)
      return
    }
    const target = model
    const previous = warmed
    warmed = draft
    lastSent = Date.now()
    void send(draft).then(
      (result) => {
        if (result.reason === "remote") stoppedFor = target
        if (result.reason !== "busy" || warmed !== draft) return
        // Not sent: this draft still needs warming once the running warm-up or request is done.
        warmed = previous
        if (active && timer === undefined) timer = setTimeout(fire, MIN_INTERVAL_MS)
      },
      () => {},
    )
  }
  const grown = () => draft.length - commonPrefix(draft, warmed ?? "") >= MIN_GROWTH

  return {
    /** Whether the session can be warmed now: idle, with the composer on the session's own agent and model. */
    setActive(value: boolean, modelKey: string | undefined) {
      const opened = value && (!active || modelKey !== model)
      active = value
      model = modelKey
      clear()
      if (!value) {
        warmed = undefined
        return
      }
      // Opened or just went idle: the whole history may need processing, so warm at once.
      if (opened) {
        lastSent = Number.NEGATIVE_INFINITY
        fire()
      }
    },
    setDraft(value: string) {
      draft = value
      if (!active || stoppedFor === model) return
      clear()
      if (grown()) timer = setTimeout(fire, DEBOUNCE_MS)
    },
    dispose: clear,
  }
}

// A loop rather than an array: this runs on every keystroke, and a pasted draft can be long.
function commonPrefix(a: string, b: string) {
  const max = Math.min(a.length, b.length)
  let index = 0
  while (index < max && a[index] === b[index]) index++
  return index
}
