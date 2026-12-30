export * as LeadingThink from "./leading-think.js"

// shiftcode: splits `<think>…</think>` off the start of streamed content, for servers that leave a model's reasoning in
// its answer. Only a tag that begins the content counts; every later one is ordinary text.

const OPEN = "<think>"
const CLOSE = "</think>"

export interface State {
  readonly phase: "before" | "inside" | "after" | "done"
  /** The space ahead of a tag that may still come. */
  readonly lead: string
  /** Text that may still turn out to be part of a tag. */
  readonly held: string
  /** The tags as the model wrote them, with the space around them, so replayed history matches the server's cache. */
  readonly open: string
  readonly close: string
  /** What followed the opening tag, until the closing one came. */
  readonly inside: string
}

export const initial: State = { phase: "before", lead: "", held: "", open: "", close: "", inside: "" }

/** Adds a chunk and returns what it settles as reasoning and as text. */
export function push(state: State, chunk: string): { state: State; reasoning: string; text: string } {
  if (state.phase === "done") return { state, reasoning: "", text: chunk }
  if (state.phase === "before") {
    const start = state.held === "" ? chunk.trimStart() : state.held + chunk
    const lead = state.held === "" ? state.lead + chunk.slice(0, chunk.length - start.length) : state.lead
    if (start.startsWith(OPEN))
      return push({ ...state, phase: "inside", lead: "", held: "", open: lead + OPEN }, start.slice(OPEN.length))
    if (OPEN.startsWith(start)) return { state: { ...state, lead, held: start }, reasoning: "", text: "" }
    return { state: { ...state, phase: "done", lead: "", held: "" }, reasoning: "", text: lead + start }
  }
  if (state.phase === "inside") {
    const input = state.held + chunk
    const end = input.indexOf(CLOSE)
    if (end < 0) {
      const reasoning = input.slice(0, input.length - partial(input))
      return {
        state: { ...state, held: input.slice(reasoning.length), inside: state.inside + reasoning },
        reasoning,
        text: "",
      }
    }
    const rest = push({ ...state, phase: "after", held: "", close: CLOSE, inside: "" }, input.slice(end + CLOSE.length))
    return { ...rest, reasoning: input.slice(0, end) }
  }
  const text = chunk.trimStart()
  const close = state.close + chunk.slice(0, chunk.length - text.length)
  return { state: { ...state, phase: text === "" ? "after" : "done", close }, reasoning: "", text }
}

/** Settles what is held once the content can't continue it. */
export function flush(state: State): { state: State; reasoning: string; text: string } {
  const done: State = { ...state, phase: "done", lead: "", held: "" }
  if (state.phase === "inside")
    return { state: { ...done, inside: state.inside + state.held }, reasoning: state.held, text: "" }
  return { state: done, reasoning: "", text: state.lead + state.held }
}

/** Whether output that never closed its tag is about the tag, as in "<think> is the tag Qwen uses", not a thought. */
export function isProse(state: State) {
  // A thought starts on a new line, right after the tag, or with a capital. A sentence about the tag goes on.
  return /^(?:[^\S\r\n]+\p{Ll}|[,.:;)])/u.test(state.inside)
}

/** How many characters at the end of `text` could begin the closing tag. */
function partial(text: string) {
  for (let length = Math.min(CLOSE.length - 1, text.length); length > 0; length--)
    if (CLOSE.startsWith(text.slice(-length))) return length
  return 0
}
