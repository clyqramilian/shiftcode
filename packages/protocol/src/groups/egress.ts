import { Egress } from "@opencode/schema/egress"
import { SessionID } from "@opencode/schema/session-id"
import { Schema } from "effect"
import { HttpApiEndpoint, OpenApi } from "effect/http-api"

// shiftcode: the egress ledger.

/** Lives in the `server.experimental` group (see `groups/experimental.ts`). */
export const EgressEndpoints = [
  HttpApiEndpoint.get("egress.list", "/api/experimental/egress/session/:sessionID", {
    params: { sessionID: SessionID },
    success: Schema.Struct({ data: Schema.Array(Egress.Entry) }),
  }).annotateMerge(
    OpenApi.annotations({
      identifier: "experimental.egress.list",
      summary: "List what a session sent off the machine",
      description:
        "List the requests that carried the session's content to a non-loopback host, its subagents' included, oldest first. Holds metadata only. Experimental: may change without compatibility guarantees.",
      transform: (operation) => ({ ...operation, tags: ["experimental"] }),
    }),
  ),
]
