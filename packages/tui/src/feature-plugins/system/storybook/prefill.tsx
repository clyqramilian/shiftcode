// shiftcode: prefill seconds and cache hits per turn (assistant footer) and per session (sidebar), from fixtures.
import type { Plugin } from "@opencode/plugin/tui"
import { useTerminalDimensions } from "@opentui/solid"
import { createMemo, createSignal, For } from "solid-js"
import { SessionTurn } from "@opencode/util/session-turn"
import { TurnPrefill } from "../../../component/turn-prefill"
import { Prefill } from "../../../util/prefill"
import { Locale } from "../../../util/locale"
import { SidebarContext } from "../../sidebar/context"
import { prefillFixtures } from "./prefill.fixtures"
import type { Story } from "./index"
import { StoryFooter } from "./footer"

// The footer line shortens below 100 columns and hides below 60; these widths show each form.
const widths = [120, 80, 50]

function PrefillStory(props: { context: Plugin.Context }) {
  const dimensions = useTerminalDimensions()
  const theme = props.context.theme
  const [selected, setSelected] = createSignal(1)
  const [width, setWidth] = createSignal(0)
  const fixture = createMemo(() => prefillFixtures[selected()])
  // The assistant steps that end a turn carry its footer, as in the session view.
  const footers = createMemo(() =>
    fixture().messages.flatMap((message, index, messages) =>
      message.type === "assistant" && messages[index + 1]?.type === "idle"
        ? [{ message, totals: Prefill.turn(messages, message), duration: SessionTurn.duration(messages, message) }]
        : [],
    ),
  )
  const context: Plugin.Context = {
    ...props.context,
    data: {
      ...props.context.data,
      session: {
        ...props.context.data.session,
        get: () => undefined,
        cost: () => fixture().cost,
        message: { ...props.context.data.session.message, list: () => fixture().messages },
      },
    },
  }

  props.context.keymap.layer(() => ({
    commands: [
      {
        bind: "escape",
        title: "Back to storybook",
        group: "Storybook",
        run: () => props.context.ui.router.navigate({ type: "plugin", name: "storybook" }),
      },
      ...prefillFixtures.map((item, index) => ({
        bind: String(index + 1),
        title: item.title,
        group: "Storybook",
        run: () => setSelected(index),
      })),
      {
        bind: "w",
        title: "Cycle footer width",
        group: "Storybook",
        run: () => setWidth((index) => (index + 1) % widths.length),
      },
    ],
  }))

  return (
    <box width={dimensions().width} height={dimensions().height} backgroundColor={theme.background.base}>
      <box flexDirection="row" flexGrow={1} paddingTop={1} paddingLeft={2} paddingRight={2} gap={4}>
        <box flexGrow={1} flexDirection="column" minWidth={0}>
          <text fg={theme.text.base}>{fixture().title}</text>
          <text fg={theme.text.muted}>{fixture().description}</text>
          <box height={1} />
          <For each={footers()}>
            {(item, index) => (
              <box flexDirection="column" paddingBottom={1}>
                <text fg={theme.text.muted}>Turn {index() + 1}</text>
                <box paddingLeft={3} width={widths[width()]}>
                  <text>
                    <span style={{ fg: theme.text.base }}>Build</span>
                    <span style={{ fg: theme.text.muted }}> · Qwen 3.8 Flash Next</span>
                    <span style={{ fg: theme.text.muted }}> · {Locale.duration(item.duration)}</span>
                    <TurnPrefill totals={item.totals} width={widths[width()]} />
                  </text>
                </box>
              </box>
            )}
          </For>
        </box>
        <box width={38} flexShrink={0} backgroundColor={theme.background.raised.base} padding={1}>
          <SidebarContext context={context} sessionID="fixture-session" />
        </box>
      </box>
      <StoryFooter
        context={props.context}
        title="storybook / prefill"
        details={[fixture().title, `footer ${widths[width()]} columns`]}
        message="Per-turn footer on the left, session totals in the sidebar"
        controls={[
          ...prefillFixtures.map((item, index) => ({ shortcut: String(index + 1), label: item.title.toLowerCase() })),
          { shortcut: "w", label: "footer width" },
          { shortcut: "esc", label: "back" },
        ]}
      />
    </box>
  )
}

export const prefillStory: Story = {
  id: "prefill",
  title: "Prefill and cache hits",
  render: (context) => <PrefillStory context={context} />,
}
