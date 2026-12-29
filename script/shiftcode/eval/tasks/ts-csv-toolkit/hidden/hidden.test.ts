import { describe, expect, test } from "bun:test"
import { CsvError, parse, stringify } from "./src/csv"
import { summarize } from "./src/stats"
import { fromRecords, toRecords } from "./src/table"

describe("parse", () => {
  test("basics", () => {
    expect(parse("")).toEqual([])
    expect(parse("a,b\n1,2\n")).toEqual([["a", "b"], ["1", "2"]])
    expect(parse("a,b\r\n1,2")).toEqual([["a", "b"], ["1", "2"]])
    expect(parse("a,,c")).toEqual([["a", "", "c"]])
    expect(parse(" a , b ")).toEqual([[" a ", " b "]])
    expect(parse("a\n\nb\n")).toEqual([["a"], [""], ["b"]])
  })

  test("quotes", () => {
    expect(parse('"a,b","say ""hi""",c')).toEqual([["a,b", 'say "hi"', "c"]])
    expect(parse('"line\nbreak",x\r\n"crlf\r\ninside",y\n')).toEqual([["line\nbreak", "x"], ["crlf\r\ninside", "y"]])
    expect(parse('""')).toEqual([[""]])
    expect(parse('a,""\n')).toEqual([["a", ""]])
  })

  test("delimiter", () => {
    expect(parse("a;b\n1;\"2;3\"", ";")).toEqual([["a", "b"], ["1", "2;3"]])
    expect(parse("a\tb", "\t")).toEqual([["a", "b"]])
  })

  test("errors carry the line number", () => {
    const fails = (text: string, line: number) => {
      try {
        parse(text)
      } catch (e) {
        expect(e).toBeInstanceOf(CsvError)
        expect((e as Error).message).toContain(`line ${line}`)
        return
      }
      throw new Error(`expected ${JSON.stringify(text)} to throw`)
    }
    fails('a,"never closed\nb', 1)
    fails('a\nb,"x"y\n', 2)
    fails('a\n"ok\nstill ok",\nc,"open', 4)
  })
})

describe("stringify", () => {
  test("quoting", () => {
    expect(stringify([])).toBe("")
    expect(stringify([["a", "b"], ["1", "2"]])).toBe("a,b\n1,2\n")
    expect(stringify([["a,b", 'q"', "x\ny", " pad", "plain"]])).toBe('"a,b","q""","x\ny"," pad",plain\n')
    expect(stringify([["a;b", "c,d"]], ";")).toBe('"a;b";c,d\n')
    expect(stringify([[""]])).toBe("\n")
  })

  test("round trip", () => {
    const rows = [["h1", "h 2", ""], ['"', ",", "\r\n"], ["", "", ""], [" x ", "y", "z"], [""]]
    expect(parse(stringify(rows))).toEqual(rows)
    expect(parse(stringify(rows, ";"), ";")).toEqual(rows)
  })
})

describe("table", () => {
  test("toRecords", () => {
    expect(toRecords([])).toEqual([])
    expect(toRecords([["a", "b"]])).toEqual([])
    expect(toRecords([["a", "b"], ["1", "2"], ["3"]])).toEqual([{ a: "1", b: "2" }, { a: "3", b: "" }])
    expect(() => toRecords([["a"], ["1", "2"]])).toThrow()
    expect(() => toRecords([["a", "a"], ["1", "2"]])).toThrow()
    expect(() => toRecords([["a", ""], ["1", "2"]])).toThrow()
  })

  test("fromRecords", () => {
    expect(fromRecords([{ a: "1", b: "2" }, { b: "3", c: "4" }])).toEqual([["a", "b", "c"], ["1", "2", ""], ["", "3", "4"]])
    expect(fromRecords([{ a: "1", b: "2" }], ["b", "z"])).toEqual([["b", "z"], ["2", ""]])
    expect(fromRecords([])).toEqual([[]])
  })
})

describe("summarize", () => {
  test("numeric and text columns", () => {
    const csv = "name,age,city,score,blank\nAda,36,Stockholm,1.5,\nBo,, Uppsala ,2,\nCy,41,Stockholm,-0.5,\nDi,29,Uppsala,abc,\n"
    expect(summarize(csv)).toEqual([
      { name: "name", type: "text", count: 4, empty: 0, distinct: 4, top: "Ada" },
      { name: "age", type: "number", count: 3, empty: 1, min: 29, max: 41, mean: 35.33, sum: 106 },
      { name: "city", type: "text", count: 4, empty: 0, distinct: 3, top: "Stockholm" },
      { name: "score", type: "text", count: 4, empty: 0, distinct: 4, top: "-0.5" },
      { name: "blank", type: "text", count: 0, empty: 4, distinct: 0, top: null },
    ])
  })

  test("quoted numbers and ties", () => {
    const csv = 'n,t\n" 7 ",b\n3,a\n"1e3",b\n2,a\n'
    expect(summarize(csv)).toEqual([
      { name: "n", type: "number", count: 4, empty: 0, min: 2, max: 1000, mean: 253, sum: 1012 },
      { name: "t", type: "text", count: 4, empty: 0, distinct: 2, top: "a" },
    ])
  })

  test("header only", () => {
    expect(summarize("a,b\n")).toEqual([
      { name: "a", type: "text", count: 0, empty: 0, distinct: 0, top: null },
      { name: "b", type: "text", count: 0, empty: 0, distinct: 0, top: null },
    ])
  })
})
