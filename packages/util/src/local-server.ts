export * as LocalServer from "./local-server.js"

import { Product } from "./product.js"

// shiftcode: tells model servers on this machine or the local network from cloud APIs. Nothing here knows which
// inference engine is behind the address.

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "0.0.0.0"])

/** RFC 1918, link-local and carrier-grade NAT (which Tailscale uses) IPv4 ranges. */
const PRIVATE_V4 = /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/
/** Unique-local and link-local IPv6, as `URL.hostname` prints them. */
const PRIVATE_V6 = /^\[(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/

export function isLocal(baseURL: unknown) {
  if (typeof baseURL !== "string" || !URL.canParse(baseURL)) return false
  const host = new URL(baseURL).hostname
  if (LOOPBACK.has(host)) return true
  if (/^[\d.]+$/.test(host)) return host.startsWith("127.") || PRIVATE_V4.test(host)
  if (host.startsWith("[")) return PRIVATE_V6.test(host)
  // A name without a dot resolves on the local network only.
  return !host.includes(".") || /\.(local|lan|internal|ts\.net)$/.test(host)
}

/**
 * Whether a model at this address may be used without anyone choosing it. In ShiftCode only a local one may, so a
 * missing, mistyped or not yet loaded model never sends a prompt to a cloud model by accident.
 */
export function automatic(baseURL: unknown, localOnly = Product.shiftcode) {
  return !localOnly || isLocal(baseURL)
}
