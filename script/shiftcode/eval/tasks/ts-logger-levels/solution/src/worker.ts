import { defaults, type Config } from "./config"
import { parseLevel } from "./level"
import { Logger } from "./logger"

export function startWorker(config: Config = defaults) {
  const logger = new Logger(`${config.name}-worker`, parseLevel(config.workerLogLevel ?? config.logLevel))
  logger.info("worker started")
  return {
    logger,
    process(job: { id: number; fail?: boolean }) {
      logger.debug(`job ${job.id} picked up`)
      if (job.fail) {
        logger.error(`job ${job.id} failed`)
        return false
      }
      logger.info(`job ${job.id} done`)
      return true
    },
  }
}
