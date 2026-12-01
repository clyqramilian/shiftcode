import { Level } from "./level"

export class Logger {
  readonly lines: string[] = []

  constructor(
    readonly name: string,
    readonly level: Level = Level.Info,
  ) {}

  log(level: Level, message: string) {
    if (level < this.level) return
    this.lines.push(`[${Level[level].toLowerCase()}] ${this.name}: ${message}`)
  }

  debug(message: string) {
    this.log(Level.Debug, message)
  }

  info(message: string) {
    this.log(Level.Info, message)
  }

  warn(message: string) {
    this.log(Level.Warn, message)
  }

  error(message: string) {
    this.log(Level.Error, message)
  }
}
