import { parse } from "./csv"

export type ColumnSummary =
  | { name: string; type: "number"; count: number; empty: number; min: number; max: number; mean: number; sum: number }
  | { name: string; type: "text"; count: number; empty: number; distinct: number; top: string | null }

export function summarize(csvText: string): ColumnSummary[] {
  const [header = [], ...rows] = parse(csvText)
  return header.map((name, column) => {
    const values = rows.map((row) => row[column] ?? "")
    const filled = values.filter((value) => value !== "")
    const empty = values.length - filled.length
    const numbers = filled.map((value) => (value.trim() === "" ? NaN : Number(value.trim())))
    if (filled.length && numbers.every(Number.isFinite)) {
      const sum = numbers.reduce((a, b) => a + b, 0)
      return {
        name,
        type: "number",
        count: filled.length,
        empty,
        min: Math.min(...numbers),
        max: Math.max(...numbers),
        mean: Math.round((sum / numbers.length) * 100) / 100,
        sum,
      }
    }
    const counts = new Map<string, number>()
    for (const value of filled) counts.set(value, (counts.get(value) ?? 0) + 1)
    const top = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))[0]?.[0] ?? null
    return { name, type: "text", count: filled.length, empty, distinct: counts.size, top }
  })
}
