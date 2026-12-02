const UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"]

/** Human-readable size, e.g. formatBytes(1536) === "1.5 KiB". */
export function formatBytes(bytes: number, decimals = 1): string {
  const sign = bytes < 0 ? "-" : ""
  let value = Math.abs(bytes)
  let unit = 0
  // Compare the rounded value, so 1048575 B is "1.0 MiB" rather than "1024.0 KiB".
  while (unit < UNITS.length - 1 && (unit === 0 ? value : Number(value.toFixed(decimals))) >= 1024) {
    value /= 1024
    unit++
  }
  if (unit === 0) return `${sign}${value} B`
  return `${sign}${value.toFixed(decimals)} ${UNITS[unit]}`
}
