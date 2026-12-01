export * as Warmup from "./warmup"

// shiftcode: prompt warm-up from the interface.
//
// When the interface opens on a new session, it asks the server to send the system prompt and tools of that session's
// first request to the model, while the user is still typing. The server sends it only to a model server on this
// machine, and only while no session request runs; see `SessionWarmup` in core. An existing session's composer asks for
// its next request the same way (`component/prompt/warmup.ts`).
import * as Autostart from "./autostart"

/** Release builds warm up unless `"warmup": false` is set in cli.json. */
export const enabled = (input: { readonly channel: string; readonly setting: boolean | undefined }) =>
  input.channel === "shiftcode" && input.setting !== false

/**
 * Waits until every server autostart has just started answers, so the warm-up does not fail against a server that is
 * still loading its model. Gives up after `timeout` milliseconds.
 */
export async function serversReady(outcomes: readonly Autostart.Outcome[], timeout = 10 * 60_000) {
  const started = outcomes.filter((outcome) => outcome.type === "started").map((outcome) => outcome.server)
  const end = Date.now() + timeout
  while (true) {
    const ready = await Promise.all(started.map((server) => Autostart.answers(server.probe)))
    if (ready.every(Boolean)) return true
    if (Date.now() >= end) return false
    await Bun.sleep(Math.min(2_000, end - Date.now()))
  }
}
