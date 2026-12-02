export * as ConfigStuck from "./stuck.js"

// shiftcode: when to tell a local model it is going in circles, and when to ask the user.
import { Schema } from "effect"
import { optional, PositiveInt } from "../schema.js"

export class Info extends Schema.Class<Info>("Config.Stuck")({
  enabled: Schema.Boolean.pipe(optional).annotate({
    description: "Watch for a model going in circles, nudge it, then offer a Claude Code handoff (default: true)",
  }),
  repeat: PositiveInt.pipe(optional).annotate({
    description: "The same tool call with the same arguments and the same result this many times (default: 3)",
  }),
  edit_misses: PositiveInt.pipe(optional).annotate({
    description: "Edits of one file whose oldString was not found this many times (default: 3)",
  }),
  command_failures: PositiveInt.pipe(optional).annotate({
    description: "The same shell command failing with the same output this many times in a row (default: 3)",
  }),
  idle_steps: PositiveInt.pipe(optional).annotate({
    description: "Steps in a row that run tools, change no file and include failures (default: 12)",
  }),
}) {}
