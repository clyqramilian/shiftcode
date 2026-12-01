Finish the cart reducer in `src/cart.ts`:

1. `add` with a SKU that is already in the cart should increase its quantity instead of adding a second line.
2. New action `{ type: "setQuantity", sku, quantity }`: sets a line's quantity; 0 or less removes the line; an unknown SKU leaves the state unchanged.
3. New action `{ type: "applyCoupon", code }`: looks the code up in `COUPONS` (case-insensitive) and stores it in `state.coupon` (uppercased), clearing `state.error`. An unknown code leaves the coupon unchanged and sets `state.error` to `Unknown coupon: <code>`.
4. New action `{ type: "clear" }`: empties the cart and removes the coupon and error.
5. `cartTotal(state)` must apply the coupon's percentage discount to the subtotal, rounded to the nearest whole cent (half up).

The reducer must never mutate the state it is given. Update the `Action` type to match, add tests in `src/cart.test.ts`, and run `bun test`.
