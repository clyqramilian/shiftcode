import { expect, test } from "bun:test"
import { cartReducer, cartTotal, initialState, itemCount } from "./cart"

const tea = { sku: "tea", name: "Tea", priceCents: 4900, quantity: 1 }

test("add and remove", () => {
  const added = cartReducer(initialState, { type: "add", line: tea })
  expect(itemCount(added)).toBe(1)
  expect(cartTotal(added)).toBe(4900)
  expect(cartReducer(added, { type: "remove", sku: "tea" }).lines).toEqual([])
})
