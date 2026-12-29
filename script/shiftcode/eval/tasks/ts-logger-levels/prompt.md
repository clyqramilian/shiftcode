Log levels are plain strings today and `Logger` ignores its level. Refactor:

1. Add `src/level.ts` exporting `enum Level { Debug, Info, Warn, Error }` (in that order, so they compare numerically) and `parseLevel(name: string): Level`, which is case-insensitive, accepts `warning` as `Warn`, and throws an `Error` for anything else.
2. Change `Logger` in `src/logger.ts` to take a `Level` (default `Level.Info`) instead of a string, and to drop messages below its level. The output format stays `[warn] name: message`.
3. `createApp` in `src/app.ts` and `startWorker` in `src/worker.ts` get level names from `src/config.ts`; convert them with `parseLevel`.

Keep the tests in `src/` passing (`bun test`) and add tests for the new behavior.
