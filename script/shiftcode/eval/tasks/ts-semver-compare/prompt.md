In `src/semver.ts`, add two exported functions:

- `compareVersions(a: string, b: string): -1 | 0 | 1` that orders versions by SemVer 2.0.0 precedence, including pre-release identifiers (`1.0.0-alpha < 1.0.0-alpha.1 < 1.0.0-alpha.beta < 1.0.0-beta < 1.0.0-beta.2 < 1.0.0-beta.11 < 1.0.0-rc.1 < 1.0.0`). Build metadata (`+build.5`) is ignored, and an optional leading `v` is allowed.
- `sortVersions(versions: string[]): string[]` that returns a new array sorted ascending, without changing the input.

Both throw an `Error` for anything that isn't a valid version, including leading zeros in numeric parts (`01.2.3`, `1.0.0-01`) and empty identifiers (`1.0.0-alpha..1`). You'll need to extend `parseVersion`, which only handles plain `major.minor.patch` today. Add tests to `src/semver.test.ts` and run `bun test`.
