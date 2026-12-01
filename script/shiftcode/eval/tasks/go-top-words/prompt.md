Implement `TopWords(text string, n int) []WordCount` in `wordfreq.go`:

- Words are runs of Unicode letters and digits; an apostrophe between two letters stays inside the word (`don't`), any other character separates words. Compare words case-insensitively and report them lowercased.
- Return the `n` most frequent words, most frequent first; equal counts are ordered alphabetically (byte order of the lowercased word).
- `n <= 0` returns an empty (non-nil) slice; `n` larger than the number of distinct words returns all of them.

Add tests to `wordfreq_test.go` and run `go test ./...`.
