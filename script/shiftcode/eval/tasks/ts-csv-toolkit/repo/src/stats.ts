export type ColumnSummary =
  | { name: string; type: "number"; count: number; empty: number; min: number; max: number; mean: number; sum: number }
  | { name: string; type: "text"; count: number; empty: number; distinct: number; top: string | null }

export function summarize(csvText: string): ColumnSummary[] {
  throw new Error("not implemented")
}
