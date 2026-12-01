export class CsvError extends Error {}

export function parse(text: string, delimiter = ","): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let line = 1
  let i = 0
  if (text === "") return rows
  while (true) {
    let field = ""
    if (text[i] === '"') {
      const start = line
      i++
      while (true) {
        if (i >= text.length) throw new CsvError(`Unclosed quote starting on line ${start}`)
        if (text[i] === '"') {
          if (text[i + 1] === '"') {
            field += '"'
            i += 2
            continue
          }
          i++
          break
        }
        if (text[i] === "\n") line++
        field += text[i]
        i++
      }
      const next = text[i]
      if (next !== undefined && next !== delimiter && next !== "\n" && !(next === "\r" && text[i + 1] === "\n"))
        throw new CsvError(`Unexpected character after closing quote on line ${start}`)
    } else {
      while (i < text.length && text[i] !== delimiter && text[i] !== "\n" && !(text[i] === "\r" && text[i + 1] === "\n")) {
        field += text[i]
        i++
      }
    }
    row.push(field)
    if (text[i] === delimiter) {
      i++
      continue
    }
    rows.push(row)
    row = []
    if (i >= text.length) break
    i += text[i] === "\r" ? 2 : 1
    line++
    if (i >= text.length) break
  }
  return rows
}

export function stringify(rows: string[][], delimiter = ","): string {
  return rows.map((row) => row.map((field) => quote(field, delimiter)).join(delimiter) + "\n").join("")
}

function quote(field: string, delimiter: string) {
  const needs = field.includes(delimiter) || /["\r\n]/.test(field) || field !== field.trim()
  return needs ? `"${field.replaceAll('"', '""')}"` : field
}
