package wordfreq

import (
	"reflect"
	"testing"
)

func TestHiddenTopWords(t *testing.T) {
	cases := []struct {
		name string
		text string
		n    int
		want []WordCount
	}{
		{"simple", "the cat and the hat", 2, []WordCount{{"the", 2}, {"and", 1}}},
		{"case", "Go go GO gopher", 5, []WordCount{{"go", 3}, {"gopher", 1}}},
		{"ties alphabetical", "b a c b a c", 3, []WordCount{{"a", 2}, {"b", 2}, {"c", 2}}},
		{"punctuation", "Hello, world! Hello... world? (hello)", 5, []WordCount{{"hello", 3}, {"world", 2}}},
		{"apostrophes", "don't stop 'quoted' rock'n'roll it's", 10, []WordCount{{"don't", 1}, {"it's", 1}, {"quoted", 1}, {"rock'n'roll", 1}, {"stop", 1}}},
		{"digits", "route 66 and route 9 a9", 2, []WordCount{{"route", 2}, {"66", 1}}},
		{"unicode", "Smörgås smörgås, ÅÄÖ åäö!", 5, []WordCount{{"smörgås", 2}, {"åäö", 2}}},
		{"n larger than distinct", "one two", 10, []WordCount{{"one", 1}, {"two", 1}}},
		{"empty text", "  ...  ", 3, []WordCount{}},
	}
	for _, c := range cases {
		got := TopWords(c.text, c.n)
		if !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: TopWords(%q, %d) = %v, want %v", c.name, c.text, c.n, got, c.want)
		}
	}
}

func TestHiddenNonPositiveN(t *testing.T) {
	for _, n := range []int{0, -1} {
		got := TopWords("a b c", n)
		if got == nil || len(got) != 0 {
			t.Errorf("TopWords(_, %d) = %#v, want empty non-nil slice", n, got)
		}
	}
}
