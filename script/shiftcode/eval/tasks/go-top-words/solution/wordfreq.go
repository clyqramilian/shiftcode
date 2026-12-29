// Package wordfreq counts words in text.
package wordfreq

import (
	"sort"
	"strings"
	"unicode"
)

// WordCount is a word and how often it occurs.
type WordCount struct {
	Word  string
	Count int
}

// TopWords returns the n most frequent words in text.
func TopWords(text string, n int) []WordCount {
	result := []WordCount{}
	if n <= 0 {
		return result
	}
	counts := map[string]int{}
	runes := []rune(strings.ToLower(text))
	var word []rune
	flush := func() {
		if len(word) > 0 {
			counts[string(word)]++
			word = word[:0]
		}
	}
	for i, r := range runes {
		switch {
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			word = append(word, r)
		case r == '\'' && len(word) > 0 && unicode.IsLetter(runes[i-1]) && i+1 < len(runes) && unicode.IsLetter(runes[i+1]):
			word = append(word, r)
		default:
			flush()
		}
	}
	flush()
	for w, c := range counts {
		result = append(result, WordCount{w, c})
	}
	sort.Slice(result, func(i, j int) bool {
		if result[i].Count != result[j].Count {
			return result[i].Count > result[j].Count
		}
		return result[i].Word < result[j].Word
	})
	if n < len(result) {
		result = result[:n]
	}
	return result
}
