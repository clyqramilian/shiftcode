export * as SessionSystemPrompt from "./system-prompt.js"

import PROMPT from "./runner/prompt/system.txt"

/** `label` gives the name the model sees for a tool, which a tool profile may change. */
export function make(tools: string[], label = (tool: string) => tool) {
  return render(PROMPT, tools, label)
}

export function render(prompt: string, tools: string[], label = (tool: string) => tool) {
  const instructions: string[] = []
  // shiftcode: one line per tool family. The tool descriptions carry the details, and every
  // character here is processed on each new session.
  if (tools.includes("shell")) instructions.push("- Prefer the dedicated file tools; use the shell for everything else.")
  if (tools.includes("edit") && tools.includes("write"))
    instructions.push(
      `- Use ${label("edit")} for targeted changes and ${label("write")} only for new files or full rewrites.`,
    )
  return prompt.replace("${OPENCODE_TOOL_GUIDANCE}", instructions.join("\n"))
}
