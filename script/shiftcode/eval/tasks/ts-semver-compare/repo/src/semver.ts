export type Version = {
  major: number
  minor: number
  patch: number
}

const PLAIN = /^(\d+)\.(\d+)\.(\d+)$/

/** Parses "1.2.3". */
export function parseVersion(text: string): Version {
  const match = PLAIN.exec(text.trim())
  if (!match) throw new Error(`Invalid version: ${text}`)
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) }
}

export function formatVersion(version: Version): string {
  return `${version.major}.${version.minor}.${version.patch}`
}
