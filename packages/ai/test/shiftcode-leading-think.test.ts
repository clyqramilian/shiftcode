import { describe, expect, test } from "bun:test"
import { LeadingThink } from "../src/utils/leading-think.js"

// shiftcode: reasoning that a server left in the answer.

const split = (chunks: ReadonlyArray<string>) => {
  const result = chunks.reduce(
    (sum, chunk) => {
      const next = LeadingThink.push(sum.state, chunk)
      return { state: next.state, reasoning: sum.reasoning + next.reasoning, text: sum.text + next.text }
    },
    { state: LeadingThink.initial, reasoning: "", text: "" },
  )
  const end = LeadingThink.flush(result.state)
  return { reasoning: result.reasoning + end.reasoning, text: result.text + end.text, state: end.state }
}

describe("a leading think block", () => {
  test.each([
    ["a block", "<think>plan</think>\n\nanswer", "plan", "answer"],
    ["space before the block", "\n<think>\nplan\n</think>answer", "\nplan\n", "answer"],
    ["an empty block", "<think></think>answer", "", "answer"],
    ["a later block", "<think>a</think>b <think>c</think>", "a", "b <think>c</think>"],
    ["a block that is not first", "answer <think>plan</think>", "", "answer <think>plan</think>"],
    ["another tag", " <thinking>plan</thinking>", "", " <thinking>plan</thinking>"],
    ["the start of a tag and nothing else", "\n<thi", "", "\n<thi"],
    ["a block that never closes", "<think>plan</thi", "plan</thi", ""],
    ["only space", " \n", "", " \n"],
    ["markup inside", "<think>a < b </b> </think>c", "a < b </b> ", "c"],
  ])("%s, wherever the chunks break", (_, input, reasoning, text) => {
    expect(split([input])).toMatchObject({ reasoning, text })
    expect(split([...input])).toMatchObject({ reasoning, text })
    for (let at = 1; at < input.length; at++)
      expect(split([input.slice(0, at), input.slice(at)])).toMatchObject({ reasoning, text })
  })

  test("remembers the tags as written", () => {
    const result = split([..."\n<think>\nplan\n</think>\n\nanswer"])
    expect(result.state.open + result.reasoning + result.state.close + result.text).toBe(
      "\n<think>\nplan\n</think>\n\nanswer",
    )
  })

  test("takes long leading space in linear time", () => {
    // Rescanning the space for every chunk would look at 20 billion characters here.
    expect(split([...Array.from({ length: 200_000 }, () => "\n"), "hi"]).text).toHaveLength(200_002)
  }, 2_000)

  test.each([
    ["<think> is the tag Qwen uses", true],
    ["<think>, then the thought", true],
    ["<think>\nis it?", false],
    ["<think>Okay", false],
    ["<think> Okay", false],
    ["<think>", false],
  ])("tells prose about the tag from a thought: %s", (input, prose) => {
    expect(LeadingThink.isProse(split([...input]).state)).toBe(prose)
  })
})
