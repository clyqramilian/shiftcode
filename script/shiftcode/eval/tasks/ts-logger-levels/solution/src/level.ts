export enum Level {
  Debug,
  Info,
  Warn,
  Error,
}

const NAMES: Record<string, Level> = {
  debug: Level.Debug,
  info: Level.Info,
  warn: Level.Warn,
  warning: Level.Warn,
  error: Level.Error,
}

export function parseLevel(name: string): Level {
  const level = NAMES[name.toLowerCase()]
  if (level === undefined) throw new Error(`Unknown log level: ${name}`)
  return level
}
