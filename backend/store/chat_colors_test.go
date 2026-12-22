package store

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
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
