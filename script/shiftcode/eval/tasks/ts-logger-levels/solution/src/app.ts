import { defaults, type Config } from "./config"
import { parseLevel } from "./level"
import { Logger } from "./logger"

export function createApp(config: Config = defaults) {
  const logger = new Logger(config.name, parseLevel(config.logLevel))
  return {
    logger,
    handle(path: string) {
      logger.debug(`request ${path}`)
      if (path === "/") return "home"
      logger.warn(`not found: ${path}`)
      return "404"
    },
  }
}
