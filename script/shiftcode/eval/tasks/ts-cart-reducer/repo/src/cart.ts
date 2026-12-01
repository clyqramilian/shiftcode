export type Line = { sku: string; name: string; priceCents: number; quantity: number }

export type State = {
  lines: Line[]
  coupon?: string
  error?: string
}

export type Action = { type: "add"; line: Line } | { type: "remove"; sku: string }

/** Percent off the subtotal, by coupon code. */
export const COUPONS: Record<string, number> = {
  WELCOME10: 10,
  STUDENT15: 15,
  HALFPRICE: 50,
}

export const initialState: State = { lines: [] }

export function cartReducer(state: State, action: Action): State {
  switch (action.type) {
    case "add":
      return { ...state, lines: [...state.lines, action.line] }
    case "remove":
      return { ...state, lines: state.lines.filter((line) => line.sku !== action.sku) }
  }
}

export function cartSubtotal(state: State): number {
  return state.lines.reduce((sum, line) => sum + line.priceCents * line.quantity, 0)
}

export function cartTotal(state: State): number {
  return cartSubtotal(state)
}

export function itemCount(state: State): number {
  return state.lines.reduce((sum, line) => sum + line.quantity, 0)
}
