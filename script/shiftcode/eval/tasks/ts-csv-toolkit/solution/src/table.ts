export function toRecords(rows: string[][]): Record<string, string>[] {
  const [header, ...body] = rows
  if (!header) return []
  if (header.some((name) => name === "")) throw new Error("Empty column name")
  if (new Set(header).size !== header.length) throw new Error("Duplicate column name")
  return body.map((row, index) => {
    if (row.length > header.length) throw new Error(`Row ${index + 2} has more fields than the header`)
    return Object.fromEntries(header.map((name, i) => [name, row[i] ?? ""]))
  })
}

export function fromRecords(records: Record<string, string>[], columns?: string[]): string[][] {
  const header = columns ?? [...new Set(records.flatMap((record) => Object.keys(record)))]
  return [header, ...records.map((record) => header.map((name) => record[name] ?? ""))]
}
