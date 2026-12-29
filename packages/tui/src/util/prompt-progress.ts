import { duration, number } from "./locale"
import { stringWidth } from "./string-width"

/** shiftcode: one `session.step.progress` update, as a local server reported it, and when it arrived. */
export interface PromptReading {
  readonly total: number
  readonly cache: number
  readonly processed: number
  /** Milliseconds the server had spent reading when it sent this update. */
  readonly time: number
  /** Local clock when the update arrived. */
  readonly received: number
}

/**
 * Tokens read of the tokens to read (cached ones excluded), and the time left at the rate so far, counted down
 * from when the update arrived. The rate needs some tokens read and some time spent, so the first update has none.
 */
export function promptProgress(reading: PromptReading, now: number) {
  const toRead = Math.max(0, reading.total - reading.cache)
  const read = Math.min(toRead, Math.max(0, reading.processed - reading.cache))
  const rate = reading.time > 0 ? read / reading.time : 0
  return {
    read,
    toRead,
    percent: toRead > 0 ? Math.floor((read / toRead) * 100) : 100,
    remaining: rate > 0 ? Math.max(0, (toRead - read) / rate - Math.max(0, now - reading.received)) : undefined,
  }
}

/**
 * The longest of `Prompt 12.4K/48.0K · 25% · 4m 15s left`, `Prompt 25% · 4m 15s left`, `25% · 4m 15s left` and `25%`
 * that fits in `width` cells, or nothing.
 */
export function promptProgressText(reading: PromptReading, now: number, width = Infinity) {
  const progress = promptProgress(reading, now)
  const percent = `${progress.percent}%`
  const remaining = progress.remaining === undefined ? "" : ` · ${left(progress.remaining)} left`
  return [
    `Prompt ${number(progress.read)}/${number(progress.toRead)} · ${percent}${remaining}`,
    `Prompt ${percent}${remaining}`,
    `${percent}${remaining}`,
    percent,
  ].find((text) => stringWidth(text) <= width)
}

function left(ms: number) {
  const seconds = Math.ceil(ms / 1000)
  return seconds < 60 ? `${seconds}s` : duration(seconds * 1000)
}
