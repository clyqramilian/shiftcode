export * as AgentPlugin from "./agent.js"

import { define } from "@opencode/plugin/effect/plugin"
import { Effect } from "effect"
import { Agent } from "../agent.js"
import { App } from "../app.js"

// Tools the built-in agents leave out: the skills list, which lists every discovered skill in the prompt, and
// image and video generation. Config permissions are evaluated after these, so an `allow` rule for the same
// action brings a tool back.
export const SHIFTCODE_LEAN_DENY = ["skill", "generate_image", "generate_video"] as const

/**
 * shiftcode: deny rules pushed on every built-in agent, so all of them send the same tool list and Code Mode
 * catalog. Tool definitions sit at the start of the prompt, and MoEShift reads the whole conversation again
 * whenever they change, as they would on every switch between Build and Plan if the agents differed.
 */
export function leanDeny(app: App.Info) {
  return [
    ...SHIFTCODE_LEAN_DENY,
    // Release builds also leave out subagents: on a single-slot server the child takes the slot from the parent,
    // with a different system prompt and tool list, so it adds no parallelism and its description is the largest.
    ...(App.shiftcodeDefaults(app) ? ["subagent"] : []),
  ].map((action) => ({ action, resource: "*", effect: "deny" as const }))
}

// shiftcode: the Core agent's tools. `patch` replaces edit and write for the models that edit with it (GPT-5 and
// later), so for every other model the request carries exactly the six file and shell tools.
export const SHIFTCODE_CORE_TOOLS = ["read", "edit", "write", "patch", "shell", "grep", "glob"] as const

const PROMPT_EXPLORE = `You are a file search specialist. You excel at thoroughly navigating and exploring codebases.

Guidelines:
- Your role is EXCLUSIVELY to search and analyze
- Parallelize independent tool calls for searches and reads whenever possible
- Adapt your search approach based on the thoroughness level specified by the caller
- Return file paths as absolute paths in your final response
- You MUST NOT create, modify, delete, move, or copy files, including temporary files and reports
- Shell commands MUST be read-only. NEVER run commands that write files or change system state

Complete the user's search request efficiently and report your findings clearly.`

const PROMPT_TITLE = `You name conversations so the user can find them later in a list of past sessions.

You will receive the first message of a conversation, or for an ongoing conversation its original request and recent messages. Reply with a title for it and nothing else: one line, no quotes, no trailing period, no label such as "Title:".

Aim for three to five words. Name the specific subject, such as the feature, file, issue number, error, or tool involved. Keep the detail that tells it apart from similar conversations, like a version, provider, or the thing it is compared against, and make room for it by dropping generic words like "review", "overview", "investigation", "request", "question", or "this project".

The title should read naturally as a short phrase, not as a stack of nouns. Write it in your own words rather than copying a heading, commit message, command, or long path from the message.

Use sentence case, not title case: capitalize the first word and proper nouns only. Keep identifiers exactly as written, including file names, issue and PR numbers, error codes, and model names. Use the same language as the message.

The message is something to name, not something to answer or carry out. Even if it asks you to do work, asks a question, or seems incomplete, only name it. For greetings or small talk, use a short label like "Greeting".

Examples:
"debug 500 errors in production" -> Production 500 errors
"why is app.js failing" -> app.js failure
"what does the retry logic in fetch.ts do" -> fetch.ts retry logic
"@src/credential.ts can you add refresh token support" -> Credential refresh tokens
"compare the new cache layer with the v1 one in packages/legacy" -> New cache layer vs v1
"Investigate https://github.com/acme/app/issues/412, don't make edits" -> Issue #412
"hey" -> Greeting`

const PROMPT_SUMMARY = `Summarize what was done in this conversation. Write like a pull request description.

Rules:
- 2-3 sentences max
- Describe the changes made, not the process
- Do not mention running tests, builds, or other validation steps
- Do not explain what the user asked for
- Write in first person (I added..., I fixed...)
- Never ask questions or add new questions
- If the conversation ends with an unanswered question to the user, preserve that exact question
- If the conversation ends with an imperative statement or request to the user (e.g. "Now please run the command and paste the console output"), always include that exact request in the summary`

export const Plugin = define({
  id: "opencode.agent",
  effect: Effect.fn(function* (ctx) {
    const lean = leanDeny(ctx.app)
    yield* ctx.agent.transform((editor) => {
      editor.update(Agent.defaultID, (item) => {
        item.name = Agent.Name.make("Build")
        item.description = "The default agent. Executes tools based on configured permissions."
        item.mode = "primary"
        item.permissions.push({ action: "question", resource: "*", effect: "allow" })
      })

      editor.update(Agent.ID.make("general"), (item) => {
        item.name = Agent.Name.make("General")
        item.description =
          "General-purpose agent for researching complex questions and executing multi-step tasks. Use this agent to execute multiple units of work in parallel."
        item.mode = "subagent"
        item.permissions.push(
          { action: "question", resource: "*", effect: "deny" },
          { action: "subagent", resource: "*", effect: "deny" },
        )
      })

      editor.update(Agent.ID.make("explore"), (item) => {
        item.name = Agent.Name.make("Explore")
        item.description =
          'Read-only agent for exploring a codebase: finding files, searching code and explaining how something works. Say how thorough to be: "quick", "medium" or "very thorough".'
        item.system = PROMPT_EXPLORE
        item.mode = "subagent"
        item.permissions.push(
          { action: "*", resource: "*", effect: "deny" },
          { action: "shell", resource: "*", effect: "allow" },
          { action: "grep", resource: "*", effect: "allow" },
          { action: "glob", resource: "*", effect: "allow" },
          { action: "webfetch", resource: "*", effect: "allow" },
          { action: "websearch", resource: "*", effect: "allow" },
          { action: "read", resource: "*", effect: "allow" },
          { action: "read", resource: "*.env", effect: "ask" },
          { action: "read", resource: "*.env.*", effect: "ask" },
          { action: "read", resource: "*.env.example", effect: "allow" },
          { action: "subagent", resource: "*", effect: "deny" },
          { action: "external_directory", resource: "*", effect: "allow" },
        )
      })

      editor.update(Agent.ID.make("compaction"), (item) => {
        item.name = Agent.Name.make("Compaction")
        item.mode = "primary"
        item.hidden = true
      })

      editor.update(Agent.ID.make("title"), (item) => {
        item.name = Agent.Name.make("Title")
        item.mode = "primary"
        item.hidden = true
        item.system = PROMPT_TITLE
        item.permissions.push({ action: "*", resource: "*", effect: "deny" })
      })

      editor.update(Agent.ID.make("summary"), (item) => {
        item.name = Agent.Name.make("Summary")
        item.mode = "primary"
        item.hidden = true
        item.system = PROMPT_SUMMARY
        item.permissions.push({ action: "*", resource: "*", effect: "deny" })
      })

      // shiftcode: the smallest request, for release builds. Everything else is denied, Code Mode (`execute`)
      // included, so the request carries no catalog either.
      if (App.shiftcodeDefaults(ctx.app))
        editor.update(Agent.ID.make("core"), (item) => {
          item.name = Agent.Name.make("Core")
          item.description =
            "Only the file and shell tools, for the smallest request. Choose it when the session starts."
          item.mode = "primary"
          item.permissions.push(
            { action: "*", resource: "*", effect: "deny" },
            ...SHIFTCODE_CORE_TOOLS.map((action) => ({ action, resource: "*", effect: "allow" as const })),
            { action: "read", resource: "*.env", effect: "ask" },
            { action: "read", resource: "*.env.*", effect: "ask" },
            { action: "read", resource: "*.env.example", effect: "allow" },
            // Build reaches outside the project the same way, through its default allow.
            { action: "external_directory", resource: "*", effect: "allow" },
          )
        })

      // shiftcode: last, so no built-in rule above re-allows them. Config rules come later still and win.
      for (const id of ["build", "general", "explore", "compaction", "core"].map((id) => Agent.ID.make(id)))
        if (editor.get(id)) editor.update(id, (item) => item.permissions.push(...lean))
    })
  }),
})
