export type Version = {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

const NUMERIC = "0|[1-9]\\d*"
const IDENT = `(?:${NUMERIC}|\\d*[a-zA-Z-][0-9a-zA-Z-]*)`
const SEMVER = new RegExp(
  `^v?(${NUMERIC})\\.(${NUMERIC})\\.(${NUMERIC})(?:-(${IDENT}(?:\\.${IDENT})*))?(?:\\+([0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*))?$`,
)

/** Parses "1.2.3", "v1.2.3-rc.1" or "1.2.3+build"; build metadata is dropped. */
export function parseVersion(text: string): Version {
  const match = SEMVER.exec(text.trim())
  if (!match) throw new Error(`Invalid version: ${text}`)
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
  }
}

export function formatVersion(version: Version): string {
  const base = `${version.major}.${version.minor}.${version.patch}`
  return version.prerelease.length ? `${base}-${version.prerelease.join(".")}` : base
}

export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const x = parseVersion(a)
  const y = parseVersion(b)
  for (const key of ["major", "minor", "patch"] as const) if (x[key] !== y[key]) return x[key] < y[key] ? -1 : 1
  // A version without a pre-release ranks above one with it.
  if (!x.prerelease.length || !y.prerelease.length)
    return x.prerelease.length === y.prerelease.length ? 0 : x.prerelease.length ? -1 : 1
  for (let i = 0; i < Math.max(x.prerelease.length, y.prerelease.length); i++) {
    const p = x.prerelease[i]
    const q = y.prerelease[i]
    if (p === undefined) return -1
    if (q === undefined) return 1
    if (p === q) continue
    const pn = /^\d+$/.test(p)
    const qn = /^\d+$/.test(q)
    if (pn && qn) return Number(p) < Number(q) ? -1 : 1
    if (pn !== qn) return pn ? -1 : 1
    return p < q ? -1 : 1
  }
  return 0
}

export function sortVersions(versions: string[]): string[] {
  return [...versions].sort(compareVersions)
}
