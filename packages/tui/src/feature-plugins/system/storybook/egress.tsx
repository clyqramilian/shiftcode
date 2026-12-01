import type { EgressEntry } from "@opencode/client"
import type { Plugin } from "@opencode/plugin/tui"
import { useTerminalDimensions } from "@opentui/solid"
import { createSignal } from "solid-js"
import { EgressDialog, EgressStatus, egressSummary } from "../../prompt/egress"
import type { Story } from "./index"
import { StoryFooter } from "./footer"

// shiftcode: the egress ledger's footer count and dialog, on fixture entries.

const sessionID = "ses_fixture"
const start = Date.UTC(2026, 11, 1, 13, 2)

const external: EgressEntry[] = [
  {
    time: start,
    sessionID,
    host: "opencode.ai",
    scope: "external",
    purpose: "compaction",
    detail: "opencode/big-pickle",
    tokens: 41_200,
  },
  {
    time: start + 60_000,
    sessionID,
    host: "mcp.exa.ai",
    scope: "external",
    purpose: "websearch",
    detail: "Exa",
    tokens: 9,
  },
  {
    time: start + 75_000,
    sessionID: "ses_fixture_child",
    host: "docs.python.org",
    scope: "external",
    purpose: "webfetch",
  },
  {
    time: start + 120_000,
    sessionID,
    host: "api.anthropic.com",
    scope: "external",
    purpose: "claude_code",
    detail: "task, plus the files Claude Code reads",
    tokens: 380,
  },
  {
    time: start + 180_000,
    sessionID,
    host: "mcp.linear.app",
    scope: "external",
    purpose: "mcp",
    detail: "linear/create_issue",
    tokens: 120,
  },
  {
    time: start + 240_000,
    sessionID,
    host: "openrouter.ai",
    scope: "external",
    purpose: "title",
    detail: "openrouter/qwen/qwen3-8b",
    tokens: 52,
  },
]

const lan: EgressEntry = {
  time: start + 30_000,
  sessionID,
  host: "mac-studio.local",
  scope: "lan",
  purpose: "model",
  detail: "moeshift/qwen-3.8-flash-next-rco-gsq-iq3-xxs",
  tokens: 14_500,
}

const initial = [external[0]!, lan, external[1]!]

function EgressStory(props: { context: Plugin.Context }) {
  const dimensions = useTerminalDimensions()
  const theme = props.context.theme
  const [entries, setEntries] = createSignal<readonly EgressEntry[]>(initial)
  const next = () => entries().filter((entry) => entry.scope === "external").length
  const open = () => props.context.ui.dialog.show(() => <EgressDialog entries={entries} />)

  props.context.keymap.layer(() => ({
    commands: [
      {
        bind: "escape",
        title: "Back to storybook",
        group: "Storybook",
        run: () => props.context.ui.router.navigate({ type: "plugin", name: "storybook" }),
      },
      { bind: "o,return", title: "Open ledger", group: "Storybook", run: open },
      {
        bind: "e",
        title: "Add external request",
        group: "Storybook",
        run: () => {
          const base = external[next() % external.length]!
          setEntries((list) => [...list, { ...base, time: start + list.length * 60_000 }])
        },
      },
      {
        bind: "l",
        title: "Add LAN request",
        group: "Storybook",
        run: () => setEntries((list) => [...list, { ...lan, time: start + list.length * 60_000 }]),
      },
      {
        bind: "n",
        title: "LAN only",
        group: "Storybook",
        run: () => setEntries([lan]),
      },
      { bind: "x", title: "Local only", group: "Storybook", run: () => setEntries([]) },
      { bind: "r", title: "Reset", group: "Storybook", run: () => setEntries(initial) },
    ],
  }))

  return (
    <box width={dimensions().width} height={dimensions().height} backgroundColor={theme.background.base}>
      <box flexGrow={1} paddingTop={1} paddingLeft={2} paddingRight={2} gap={1}>
        <text fg={theme.text.base}>Prompt footer, right side</text>
        <box flexDirection="row" justifyContent="flex-end" gap={2}>
          <text fg={theme.text.muted}>ctrl+p commands</text>
          <EgressStatus context={props.context} entries={entries} />
        </box>
        <text fg={theme.text.muted}>
          Nothing shows while the session stayed on this machine. Click the count, press o, or run /egress.
        </text>
      </box>
      <StoryFooter
        context={props.context}
        title="storybook / egress ledger"
        details={[`${egressSummary(entries()).external} external`, `${egressSummary(entries()).lan} LAN`]}
        controls={[
          { shortcut: "o", label: "open ledger" },
          { shortcut: "e", label: "add external" },
          { shortcut: "l", label: "add LAN" },
          { shortcut: "n", label: "LAN only" },
          { shortcut: "x", label: "local only" },
          { shortcut: "r", label: "reset" },
          { shortcut: "esc", label: "back" },
        ]}
      />
    </box>
  )
}

export const egressStory: Story = {
  id: "egress",
  title: "Egress ledger",
  render: (context) => <EgressStory context={context} />,
}
