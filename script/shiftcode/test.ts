#!/usr/bin/env bun
// Run one package's tests and fail only on failures that are not in script/shiftcode/test-baseline.json.
//
//   bun script/shiftcode/test.ts core
//
// The baseline lists tests that fail for reasons outside shiftcode (the machine's bash, a port in use, timing).
// Baseline tests may pass or fail; any other failure, or a run that fails without a failing test to show for it,
// fails this script. New failures are printed as baseline entries, so a known-environmental one can be added.
import os from "os"
import path from "path"
import baseline from "./test-baseline.json"

const name = process.argv[2]
if (!name || !(name in baseline))
  throw new Error(`Usage: bun script/shiftcode/test.ts <${Object.keys(baseline).join("|")}>`)
const known: Record<string, string> = baseline[name as keyof typeof baseline]

const root = path.resolve(import.meta.dir, "../..")
const report = path.join(os.tmpdir(), `shiftcode-test-${name}-${process.pid}.xml`)
const child = Bun.spawn({
  cmd: [process.execPath, "run", "test", "--reporter=junit", `--reporter-outfile=${report}`],
  cwd: path.join(root, "packages", name),
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
})
const exitCode = await child.exited
const reportFile = Bun.file(report)
const failed = (await reportFile.exists()) ? failures(await reportFile.text()) : []
const unexpected = [...new Set(failed.filter((id) => !(id in known)))]
const expected = [...new Set(failed.filter((id) => id in known))]
const recovered = Object.keys(known).filter((id) => !failed.includes(id))

console.log(`\n${name}: bun test exited with ${exitCode}; ${failed.length} failing tests`)
if (expected.length) console.log(`\nKnown failures (in the baseline):\n${expected.map((id) => `  ${id}`).join("\n")}`)
if (recovered.length)
  console.log(`\nBaseline tests that passed this run:\n${recovered.map((id) => `  ${id}`).join("\n")}`)
if (unexpected.length) {
  console.log(
    `\nNew failures (not in the baseline):\n${unexpected.map((id) => `  ${JSON.stringify(id)}: ""`).join(",\n")}`,
  )
  process.exit(1)
}
if (exitCode !== 0 && failed.length === 0) {
  console.log(`\nbun test failed without reporting a failing test (a crash, a load error or an unhandled error).`)
  process.exit(1)
}

// Each failing test as "<file> > <describe> > ... > <test>", read from Bun's JUnit report.
function failures(xml: string) {
  const suites: string[] = []
  const result: string[] = []
  const tags = xml.matchAll(/<(\/?)(testsuite|testcase|failure|error)\b([^>]*?)(\/?)>/g)
  const current = { id: "", failed: false }
  for (const tag of tags) {
    const closing = tag[1] === "/"
    const selfClosing = tag[4] === "/"
    const element = tag[2]
    const attributes = tag[3]
    if (element === "testsuite" && closing) suites.pop()
    if (element === "testsuite" && !closing) suites.push(attribute(attributes, "name"))
    if (element === "testcase" && !closing) {
      current.id = [...suites, attribute(attributes, "name")].join(" > ")
      current.failed = false
    }
    if ((element === "failure" || element === "error") && !closing) current.failed = true
    const ended = element === "testcase" && (closing || selfClosing)
    if (ended && current.failed) result.push(current.id)
  }
  return result
}

function attribute(attributes: string, key: string) {
  return (attributes.match(new RegExp(`\\b${key}="([^"]*)"`))?.[1] ?? "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&#10;", "\n")
    .replaceAll("&amp;", "&")
}
