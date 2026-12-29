const UNITS = ["B", "KB", "MB", "GB", "TB"]

/** Human-readable size, e.g. formatBytes(1536) === "1.5 KiB". */
export function formatBytes(bytes: number, decimals = 1): string {
  if (bytes === 0) return "0 B"
  const i = Math.floor(Math.log(bytes) / Math.log(1000))
  return `${(bytes / 1000 ** i).toFixed(decimals)} ${UNITS[i]}`
}
