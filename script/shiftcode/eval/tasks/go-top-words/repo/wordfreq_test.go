package wordfreq

import "testing"

func TestTopWordsSimple(t *testing.T) {
	got := TopWords("the cat and the hat", 1)
	if len(got) != 1 || got[0] != (WordCount{"the", 2}) {
		t.Fatalf("got %v", got)
	}
}
