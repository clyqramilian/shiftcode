// shiftcode: a turn's prefill and cache hits, appended to the assistant footer line. Hidden for cloud providers.
import { createMemo, Show } from "solid-js"
import { useTheme } from "../context/theme"
import { Prefill } from "../util/prefill"

/** Full below 100 columns would wrap the footer line, so it shortens there and disappears below 60. */
export function TurnPrefill(props: { totals: Prefill.Totals | undefined; width: number }) {
  const theme = useTheme()
  const label = createMemo(() => {
    if (!props.totals || props.width < 60) return
    return Prefill.format(props.totals, props.width < 100)
  })
  return <Show when={label()}>{(value) => <span style={{ fg: theme.text.muted }}> · {value()}</span>}</Show>
}
