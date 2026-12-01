import { expect, test } from "bun:test"
import { cartReducer, cartSubtotal, cartTotal, initialState, itemCount, type State } from "./src/cart"

const tea = { sku: "tea", name: "Tea", priceCents: 4900, quantity: 1 }
const mug = { sku: "mug", name: "Mug", priceCents: 12950, quantity: 2 }

function run(...actions: any[]): State {
  return actions.reduce((state, action) => cartReducer(state, action), initialState)
}

function frozen<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(frozen)
    Object.freeze(value)
  }
  return value
}

test("add merges quantities of the same SKU", () => {
  const state = run({ type: "add", line: tea }, { type: "add", line: mug }, { type: "add", line: { ...tea, quantity: 2 } })
  expect(state.lines).toEqual([{ ...tea, quantity: 3 }, mug])
  expect(itemCount(state)).toBe(5)
})

test("setQuantity", () => {
  const state = run({ type: "add", line: tea }, { type: "add", line: mug })
  expect(cartReducer(state, { type: "setQuantity", sku: "mug", quantity: 5 } as any).lines).toEqual([tea, { ...mug, quantity: 5 }])
  expect(cartReducer(state, { type: "setQuantity", sku: "mug", quantity: 0 } as any).lines).toEqual([tea])
  expect(cartReducer(state, { type: "setQuantity", sku: "tea", quantity: -1 } as any).lines).toEqual([mug])
  expect(cartReducer(state, { type: "setQuantity", sku: "nope", quantity: 3 } as any)).toEqual(state)
})

test("applyCoupon", () => {
  const state = run({ type: "add", line: tea }, { type: "applyCoupon", code: "welcome10" })
  expect(state.coupon).toBe("WELCOME10")
  expect(state.error).toBeUndefined()
  const bad = cartReducer(state, { type: "applyCoupon", code: "FREE" } as any)
  expect(bad.coupon).toBe("WELCOME10")
  expect(bad.error).toBe("Unknown coupon: FREE")
  const fixed = cartReducer(bad, { type: "applyCoupon", code: "Student15" } as any)
  expect(fixed.coupon).toBe("STUDENT15")
  expect(fixed.error).toBeUndefined()
})

test("clear", () => {
  const state = run({ type: "add", line: tea }, { type: "applyCoupon", code: "HALFPRICE" }, { type: "applyCoupon", code: "x" }, { type: "clear" })
  expect(state.lines).toEqual([])
  expect(state.coupon).toBeUndefined()
  expect(state.error).toBeUndefined()
})

test("totals with coupons", () => {
  const base = run({ type: "add", line: tea }, { type: "add", line: mug })
  expect(cartSubtotal(base)).toBe(30800)
  expect(cartTotal(base)).toBe(30800)
  expect(cartTotal(cartReducer(base, { type: "applyCoupon", code: "WELCOME10" } as any))).toBe(27720)
  expect(cartTotal(cartReducer(base, { type: "applyCoupon", code: "STUDENT15" } as any))).toBe(26180)
  const odd = run({ type: "add", line: { sku: "x", name: "X", priceCents: 333, quantity: 1 } }, { type: "applyCoupon", code: "HALFPRICE" })
  expect(cartTotal(odd)).toBe(167)
  const odd2 = run({ type: "add", line: { sku: "y", name: "Y", priceCents: 1999, quantity: 1 } }, { type: "applyCoupon", code: "STUDENT15" })
  expect(cartTotal(odd2)).toBe(1699)
})

test("never mutates its input", () => {
  const state = frozen(run({ type: "add", line: tea }, { type: "add", line: mug }))
  const actions = [
    { type: "add", line: tea },
    { type: "remove", sku: "tea" },
    { type: "setQuantity", sku: "mug", quantity: 7 },
    { type: "applyCoupon", code: "WELCOME10" },
    { type: "applyCoupon", code: "nope" },
    { type: "clear" },
  ]
  for (const action of actions) expect(() => cartReducer(state, action as any)).not.toThrow()
  expect(state.lines).toEqual([tea, mug])
})
