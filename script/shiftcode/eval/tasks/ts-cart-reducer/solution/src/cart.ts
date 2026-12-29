export type Line = { sku: string; name: string; priceCents: number; quantity: number }

export type State = {
  lines: Line[]
  coupon?: string
  error?: string
}

export type Action =
  | { type: "add"; line: Line }
  | { type: "remove"; sku: string }
  | { type: "setQuantity"; sku: string; quantity: number }
  | { type: "applyCoupon"; code: string }
  | { type: "clear" }

/** Percent off the subtotal, by coupon code. */
export const COUPONS: Record<string, number> = {
  WELCOME10: 10,
  STUDENT15: 15,
  HALFPRICE: 50,
}

export const initialState: State = { lines: [] }

export function cartReducer(state: State, action: Action): State {
  switch (action.type) {
    case "add": {
      const existing = state.lines.find((line) => line.sku === action.line.sku)
      if (!existing) return { ...state, lines: [...state.lines, action.line] }
      return {
        ...state,
        lines: state.lines.map((line) =>
          line.sku === action.line.sku ? { ...line, quantity: line.quantity + action.line.quantity } : line,
        ),
      }
    }
    case "remove":
      return { ...state, lines: state.lines.filter((line) => line.sku !== action.sku) }
    case "setQuantity": {
      if (!state.lines.some((line) => line.sku === action.sku)) return state
      if (action.quantity <= 0) return { ...state, lines: state.lines.filter((line) => line.sku !== action.sku) }
      return {
        ...state,
        lines: state.lines.map((line) => (line.sku === action.sku ? { ...line, quantity: action.quantity } : line)),
      }
    }
    case "applyCoupon": {
      const code = action.code.toUpperCase()
      if (!(code in COUPONS)) return { ...state, error: `Unknown coupon: ${action.code}` }
      const { error: _, ...rest } = state
      return { ...rest, coupon: code }
    }
    case "clear":
      return { lines: [] }
  }
}

export function cartSubtotal(state: State): number {
  return state.lines.reduce((sum, line) => sum + line.priceCents * line.quantity, 0)
}

export function cartTotal(state: State): number {
  const subtotal = cartSubtotal(state)
  const percent = state.coupon ? (COUPONS[state.coupon] ?? 0) : 0
  return Math.round((subtotal * (100 - percent)) / 100)
}

export function itemCount(state: State): number {
  return state.lines.reduce((sum, line) => sum + line.quantity, 0)
}
