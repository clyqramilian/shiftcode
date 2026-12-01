import { expect } from "bun:test"
import { Effect } from "effect"
import { HttpServer } from "effect/http"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServerProcess } from "../src/process"

// shiftcode: the egress ledger route. What gets recorded is tested in core.
it.live("lists a session's egress ledger", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("opencode-egress-routes-")).path
    const started = yield* ServerProcess.start<never, never>({
      password: "secret",
      app: { version: "test-version" },
      database: { path: ":memory:" },
      models: { fetch: false },
      config: { directory, project: false },
      fs: { filewatcher: false },
      hostname: "127.0.0.1",
      port: 0,
    })
    const base = HttpServer.formatAddress(started.address)
    const get = (path: string) =>
      Effect.promise(async () => {
        const response = await fetch(`${base}${path}`, {
          headers: { authorization: `Basic ${btoa("opencode:secret")}` },
        })
        return { status: response.status, body: await response.json() }
      })

    expect(yield* get("/api/experimental/egress/session/ses_unknown")).toEqual({ status: 200, body: { data: [] } })
    expect((yield* get("/api/experimental/egress/session/not-a-session")).status).toBe(400)
  }),
)
