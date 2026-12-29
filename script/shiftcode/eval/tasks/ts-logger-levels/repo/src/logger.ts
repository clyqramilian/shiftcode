export class Logger {
  readonly lines: string[] = []

  constructor(
    readonly name: string,
    readonly level: string = "info",
  ) {}

  log(level: string, message: string) {
    this.lines.push(`[${level}] ${this.name}: ${message}`)
  }

  debug(message: string) {
    this.log("debug", message)
  }

  info(message: string) {
    this.log("info", message)
  }

  warn(message: string) {
    this.log("warn", message)
  }

  error(message: string) {
    this.log("error", message)
  }
}
