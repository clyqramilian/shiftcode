export * as Product from "./product.js"

// shiftcode: the one place the fork's identity lives. `script/shiftcode/build.sh` defines SHIFTCODE_APP; without it
// (tests, `bun dev`, upstream's own build) every value below is opencode's, so upstream code and tests are unaffected.
declare const SHIFTCODE_APP: string | undefined

/** The command and the name of its config, data, cache and state directories. A test build uses another name. */
const app = typeof SHIFTCODE_APP === "string" ? SHIFTCODE_APP : undefined

export const shiftcode = app !== undefined
export const name = app ?? "opencode"
/** Names config files (`shiftcode.json`), project directories (`.shiftcode`) and databases, whatever the command is called. */
export const config = shiftcode ? "shiftcode" : "opencode"
export const title = shiftcode ? "ShiftCode" : "OpenCode"
export const short = shiftcode ? "SC" : "OC"
