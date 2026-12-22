package store

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
)

// Aa and BB have the same name hash, so they prefer the same hue.
func TestChatColorsDoNotDependOnOrder(t *testing.T) {
	if PickChatHue("Aa", nil) != PickChatHue("BB", nil) {
		t.Fatal("test needs two names with the same preferred hue")
	}
	first := NewFileChatColorStore(t.TempDir())
	a, err := first.Ensure("work", []string{"Aa", "BB"})
	if err != nil {
		t.Fatal(err)
	}
	second := NewFileChatColorStore(t.TempDir())
	b, _ := second.Ensure("work", []string{"BB", "Aa"})
	if !reflect.DeepEqual(a, b) || a["Aa"] == a["BB"] {
		t.Fatalf("colors differ by order or clash: %v %v", a, b)
	}
}

func TestChatColorsStayOnceAssignedAndReload(t *testing.T) {
	dir := t.TempDir()
	s := NewFileChatColorStore(dir)
	first, _ := s.Ensure("work", []string{"BB"})
	// Aa arrives later, in another chat: BB keeps its color, Aa moves.
	both, _ := s.Ensure("work", []string{"Aa", "BB"})
	if both["BB"] != first["BB"] || both["Aa"] == both["BB"] {
		t.Fatalf("an assigned color moved or clashed: %v then %v", first, both)
	}
	again, _ := NewFileChatColorStore(dir).Ensure("work", []string{"Aa", "BB"})
	if !reflect.DeepEqual(again, both) {
		t.Fatalf("colors did not survive a restart: %v vs %v", again, both)
	}
	other, _ := s.Ensure("elsewhere", []string{"Aa"})
	if other["Aa"] != PickChatHue("Aa", nil) {
		t.Fatalf("another workspace should start fresh: %v", other)
	}
}

func TestChatColorSetRefusesATakenColor(t *testing.T) {
	s := NewFileChatColorStore(t.TempDir())
	colors, _ := s.Ensure("work", []string{"mina", "omar"})
	if err := s.Set("work", "mina", colors["omar"]); !errors.Is(err, ErrChatColorTaken) {
		t.Fatalf("taking omar's color: got %v", err)
	}
	if err := s.Set("work", "mina", colors["mina"]); err != nil {
		t.Fatalf("keeping your own color must work: %v", err)
	}
	// Two people asking for the same free color at once: exactly one wins.
	free := (colors["mina"] + 90) % 360
	if free == colors["omar"] {
		free = (free + 7) % 360
	}
	var wg sync.WaitGroup
	errs := make([]error, 2)
	for i, name := range []string{"mina", "omar"} {
		wg.Add(1)
		go func() { defer wg.Done(); errs[i] = s.Set("work", name, free) }()
	}
	wg.Wait()
	if (errs[0] == nil) == (errs[1] == nil) {
		t.Fatalf("one request must win and one lose: %v", errs)
	}
}

func TestPickChatHueStaysDistinctForManyNames(t *testing.T) {
	taken := []int{}
	seen := map[int]bool{}
	for i := 0; i < 200; i++ {
		hue := PickChatHue(string(rune('a'+i%26))+string(rune('A'+i/26)), taken)
		if hue < 0 || hue > 359 || seen[hue] {
			t.Fatalf("name %d got hue %d (repeat or out of range)", i, hue)
		}
		seen[hue] = true
		taken = append(taken, hue)
	}
}

func TestChatColorFailedSaveChangesNothing(t *testing.T) {
	dir := t.TempDir()
	s := NewFileChatColorStore(dir)
	before, _ := s.Ensure("work", []string{"mina"})
	// A directory where the file should be makes every write fail.
	os.Remove(filepath.Join(dir, "chat-colors.json"))
	if err := os.Mkdir(filepath.Join(dir, "chat-colors.json"), 0o700); err != nil {
		t.Fatal(err)
	}
	free := (before["mina"] + 100) % 360
	if err := s.Set("work", "mina", free); err == nil {
		t.Fatal("the save should have failed")
	}
	if _, err := s.Ensure("work", []string{"mina", "omar"}); err == nil {
		t.Fatal("the save should have failed")
	}
	os.Remove(filepath.Join(dir, "chat-colors.json"))
	after, err := s.Ensure("work", []string{"mina"})
	if err != nil || after["mina"] != before["mina"] {
		t.Fatalf("a failed save still changed the color: %v then %v (%v)", before, after, err)
	}
}

// A note stuffed with made-up author names cannot grow the store without end.
func TestChatColorsAreCappedPerReadAndPerWorkspace(t *testing.T) {
	s := NewFileChatColorStore(t.TempDir())
	total := 0
	for round := 0; round < 15; round++ {
		names := []string{strings.Repeat("x", maxChatColorNameLen+1)}
		for i := 0; i < 500; i++ {
			names = append(names, fmt.Sprintf("fake-%02d-%03d", round, i))
		}
		got, err := s.Ensure("work", names)
		if err != nil || len(got) > maxChatColorsPerAsk {
			t.Fatalf("round %d: %d colors from one read (%v)", round, len(got), err)
		}
		total += len(got)
	}
	if total != maxChatColorNames {
		t.Fatalf("stored %d names, want the cap of %d", total, maxChatColorNames)
	}
	if err := s.Set("work", "late-arrival", 0); !errors.Is(err, ErrChatColorsFull) {
		t.Fatalf("a new name past the cap was stored: %v", err)
	}
	if err := s.Set("work", "fake-00-000", 0); err != nil && !errors.Is(err, ErrChatColorTaken) {
		t.Fatalf("a stored name must stay changeable at the cap: %v", err)
	}
	if got, _ := s.Ensure("work", []string{"late-arrival"}); len(got) != 0 {
		t.Fatalf("a name past the cap still got a color: %v", got)
	}
}

// The length limit counts characters, like a chat label, not bytes.
func TestChatColorsAcceptALongNonLatinName(t *testing.T) {
	s := NewFileChatColorStore(t.TempDir())
	name := strings.Repeat("\u0627", maxChatColorNameLen) // 60 letters, 120 bytes
	got, _ := s.Ensure("work", []string{name, name + "\u0627"})
	if _, ok := got[name]; !ok || len(got) != 1 {
		t.Fatalf("want a color for the 60 letter name only, got %d", len(got))
	}
}
