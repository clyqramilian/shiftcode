export type Config = {
  name: string
  logLevel: string
  workerLogLevel?: string
}

export const defaults: Config = { name: "shop", logLevel: "info" }
