import type { EgressEntry } from "@opencode/client"
import { Plugin } from "@opencode/plugin/tui"
import type { ScrollBoxRenderable } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type Accessor } from "solid-js"
import { useConfig } from "../../config"
import { Keymap } from "../../context/keymap"
import { useTheme } from "../../context/theme"
import { DialogHeader, DialogLayout } from "../../ui/dialog"
import { getScrollAcceleration } from "../../util/scroll"

// shiftcode: the egress ledger, which lists what a session sent off the machine. The server records it; this plugin
// shows a count under the prompt and the list in /egress.

const REFRESH_EVENTS = [
  "session.step.started",
  "session.step.ended",
  "session.tool.called",
  "session.tool.success",
  "session.tool.failed",
  "session.compaction.started",
  "session.renamed",
  "session.execution.succeeded",
] as const

const PURPOSE: Record<EgressEntry["purpose"], string> = {
  model: "model",
  compaction: "compaction",
  title: "title",
  generate: "generate",
  webfetch: "webfetch",
  websearch: "web search",
  claude_code: "Claude Code",
  mcp: "MCP tool",
}

export function egressSummary(entries: readonly EgressEntry[]) {
  const external = entries.filter((entry) => entry.scope === "external")
  return {
    external: external.length,
    lan: entries.length - external.length,
    hosts: [...new Set(external.map((entry) => entry.host))],
  }
}

/** The footer label, or nothing while everything stayed on this machine. */
export function egressLabel(entries: readonly EgressEntry[]) {
  const summary = egressSummary(entries)
  if (summary.external > 0) return `↑ ${summary.external} external`
  if (summary.lan > 0) return `↑ ${summary.lan} LAN`
}

/**
 * The ledger of the Session's top-level Session. It is fetched only once there is reason to: when the family has a
 * model reply (a request has been made) or the ledger is opened, and again shortly after the family starts a step,
 * calls a tool, compacts or is named, the moments a request can leave. A failed or unsupported request shows nothing
 * and is not retried.
 */
export function createEgress(
  context: Plugin.Context,
  sessionID: Accessor<string | undefined>,
  options: { readonly eager?: boolean } = {},
) {
  const [entries, setEntries] = createSignal<readonly EgressEntry[]>([])
  const root = createMemo(() => {
    const id = sessionID()
    return id && context.data.session.root(id)
  })
  const replied = createMemo(() => {
    const id = root()
    if (!id) return false
    return [id, ...context.data.session.family(id)].some((member) =>
      context.data.session.message.list(member)?.some((message) => message.type === "assistant"),
    )
  })
  // A reply older than the latest request is dropped.
  const turn = { value: 0 }
  const load = () => {
    const id = root()
    if (!id) return
    const current = ++turn.value
    // Wrapped so a synchronous throw from the transport is handled like a rejection.
    void Promise.resolve()
      .then(() => context.client.experimental.egress.list({ sessionID: id }))
      .then(
        (next) => {
          if (current === turn.value && root() === id) setEntries(next)
        },
        // A server without the ledger answers with an error; keep what is shown.
        () => undefined,
      )
  }
  const timer: { value?: ReturnType<typeof setTimeout> } = {}
  const schedule = () => {
    clearTimeout(timer.value)
    timer.value = setTimeout(load, 300)
  }
  onCleanup(() => clearTimeout(timer.value))
  for (const type of REFRESH_EVENTS)
    onCleanup(
      context.data.on(type, (event) => {
        const id = root()
        if (id && context.data.session.root(event.data.sessionID) === id) schedule()
      }),
    )
  onCleanup(
    context.data.on("server.connected", () => {
      if (options.eager || replied()) load()
    }),
  )
  createEffect(on(root, () => setEntries([])))
  createEffect(
    on([root, replied], ([id, active]) => {
      if (id && (options.eager || active)) load()
    }),
  )
  return entries
}

/** The count under the prompt; opens the ledger. */
export function EgressStatus(props: { context: Plugin.Context; entries: Accessor<readonly EgressEntry[]> }) {
  const [hovered, setHovered] = createSignal(false)
  const label = createMemo(() => egressLabel(props.entries()))
  const external = createMemo(() => egressSummary(props.entries()).external > 0)
  const color = () => {
    if (hovered()) return props.context.theme.text.base
    return external() ? props.context.theme.text.feedback.warning.base : props.context.theme.text.muted
  }
  return (
    <Show when={label()}>
      {(text) => (
        <box
          flexShrink={0}
          onMouseOver={() => setHovered(true)}
          onMouseOut={() => setHovered(false)}
          onMouseUp={() => props.context.ui.dialog.show(() => <EgressDialog entries={props.entries} />)}
        >
          <text fg={color()} wrapMode="none">
            {text()}
          </text>
        </box>
      )}
    </Show>
  )
}

export function EgressDialog(props: { entries: Accessor<readonly EgressEntry[]> }) {
  const theme = useTheme().surface("dialog")
  const config = useConfig().data
  const dimensions = useTerminalDimensions()
  const [scroll, setScroll] = createSignal<ScrollBoxRenderable>()
  const maxHeight = createMemo(() => Math.max(3, Math.floor(dimensions().height * 0.6)))
  const summary = createMemo(() => egressSummary(props.entries()))
  const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
  const tokens = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 })
  const detail = (entry: EgressEntry) =>
    [
      entry.scope === "lan" ? "local network" : undefined,
      entry.detail,
      entry.tokens !== undefined ? `~${tokens.format(entry.tokens)} tokens` : undefined,
    ]
      .filter(Boolean)
      .join(" · ")

  Keymap.createLayer(() => ({
    mode: "modal",
    commands: [
      ...["up", "k"].map((bind) => ({ bind, title: "Scroll up", group: "Dialog", run: () => scroll()?.scrollBy(-1) })),
      ...["down", "j"].map((bind) => ({
        bind,
        title: "Scroll down",
        group: "Dialog",
        run: () => scroll()?.scrollBy(1),
      })),
      { bind: "pageup", title: "Previous page", group: "Dialog", run: () => scroll()?.scrollBy(-maxHeight()) },
      { bind: "pagedown", title: "Next page", group: "Dialog", run: () => scroll()?.scrollBy(maxHeight()) },
    ],
  }))

  return (
    <DialogLayout header={<DialogHeader title="Sent off this machine" />}>
      <box gap={1}>
        <text fg={theme.text.muted} wrapMode="word">
          {props.entries().length === 0
            ? "Nothing in this session has left the machine."
            : [
                summary().external > 0
                  ? `${summary().external} ${summary().external === 1 ? "request" : "requests"} to ${summary().hosts.join(", ")}`
                  : undefined,
                summary().lan > 0 ? `${summary().lan} to the local network` : undefined,
              ]
                .filter(Boolean)
                .join(" · ")}
        </text>
        <Show when={props.entries().length > 0}>
          <scrollbox
            ref={setScroll}
            maxHeight={maxHeight()}
            contentOptions={{ minHeight: 0 }}
            scrollbarOptions={{ visible: false }}
            scrollAcceleration={getScrollAcceleration(config)}
          >
            <For each={props.entries()}>
              {(entry) => (
                <box>
                  <text wrapMode="word">
                    <span style={{ fg: theme.text.muted }}>{time.format(entry.time)} </span>
                    <span style={{ fg: theme.text.base }}>{PURPOSE[entry.purpose].padEnd(12)}</span>
                    <span
                      style={{
                        fg: entry.scope === "external" ? theme.text.feedback.warning.base : theme.text.muted,
                      }}
                    >
                      {entry.host}
                    </span>
                  </text>
                  <Show when={detail(entry)}>
                    {(text) => (
                      <text fg={theme.text.muted} wrapMode="word" paddingLeft={6}>
                        {text()}
                      </text>
                    )}
                  </Show>
                </box>
              )}
            </For>
          </scrollbox>
        </Show>
        <text fg={theme.text.muted} wrapMode="word">
          Metadata only; nothing sent to localhost is listed. A local MCP server or shell command can still reach the
          network on its own.
        </text>
      </box>
    </DialogLayout>
  )
}

function LiveEgressDialog(props: { context: Plugin.Context; sessionID: string }) {
  const entries = createEgress(props.context, () => props.sessionID, { eager: true })
  return <EgressDialog entries={entries} />
}

function EgressFooter(props: { context: Plugin.Context; sessionID?: string }) {
  const entries = createEgress(props.context, () => props.sessionID)
  return <EgressStatus context={props.context} entries={entries} />
}

export default Plugin.define({
  id: "shiftcode.egress",
  setup(context) {
    context.ui.slot({
      append: "prompt.footer",
      render: (props) => <EgressFooter context={context} sessionID={props.sessionID} />,
    })
    context.ui.slot({
      append: "app",
      render() {
        context.keymap.layer(() => ({
          mode: "global",
          commands: [
            {
              id: "egress.open",
              title: "Show what left this machine",
              group: "Session",
              slash: { name: "egress" },
              palette: true,
              run() {
                const current = context.ui.router.current()
                if (current.type !== "session") {
                  context.ui.toast.show({
                    message: "Open a session to see what it sent off the machine.",
                    variant: "info",
                  })
                  return
                }
                context.ui.dialog.show(() => <LiveEgressDialog context={context} sessionID={current.sessionID} />)
              },
            },
          ],
        }))
        return null
      },
    })
  },
})
