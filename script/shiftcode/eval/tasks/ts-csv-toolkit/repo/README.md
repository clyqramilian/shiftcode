# csv-toolkit

No dependencies. All functions are pure.

## `src/csv.ts`

`parse(text: string, delimiter = ","): string[][]`

- Rows end at `\n` or `\r\n`. A trailing line break at the end of the text does not start a new row; empty text is `[]`.
- A field may be quoted with `"`. Inside quotes, the delimiter, `\r` and `\n` are literal and `""` is one `"`.
- Unquoted fields are taken as-is (no trimming). An empty line is a row with one empty field: `[""]`.
- A quote that is never closed, or a character other than the delimiter or a line break right after a closing quote, throws a `CsvError` (exported) whose message includes the 1-based line number where the field started, as `line N`.

`stringify(rows: string[][], delimiter = ","): string`

- Joins fields with the delimiter and rows with `\n`, with a trailing `\n` (empty input is `""`).
- Quotes a field only when it contains the delimiter, `"`, `\r` or `\n`, or has leading or trailing spaces; inner `"` is doubled.
- `parse(stringify(rows))` must return `rows` for any rows where every row has at least one field.

## `src/table.ts`

`toRecords(rows: string[][]): Record<string, string>[]`

- The first row is the header. Each following row becomes an object keyed by header names. Missing trailing fields are `""`; extra fields throw an `Error`. A duplicate or empty header name throws an `Error`. No rows: `[]`.

`fromRecords(records: Record<string, string>[], columns?: string[]): string[][]`

- Header row first: `columns` if given, otherwise the keys in order of first appearance across all records. Missing values are `""`.

## `src/stats.ts`

`summarize(csvText: string): ColumnSummary[]` (types are in the stub), one entry per column, in order:

- `name`, `count` (non-empty values), `empty` (empty values).
- A column whose non-empty values are all numbers (`Number(value)` is finite after trimming; at least one value) is numeric: `type: "number"` with `min`, `max`, `mean` and `sum` over those values. `mean` is rounded to 2 decimals.
- Otherwise `type: "text"` with `distinct` (number of distinct non-empty values) and `top`: the most frequent non-empty value, ties broken by the value that sorts first. A column with no non-empty values is `type: "text"` with `distinct: 0` and `top: null`.
