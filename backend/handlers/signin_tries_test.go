package handlers

import (
	"net/http/httptest"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func signInClock() (*signInTries, func(time.Duration)) {
	s := newSignInTries()
	now := time.Now()
	s.now = func() time.Time { return now }
	return s, func(d time.Duration) { now = now.Add(d) }
}

// try returns 0 when the try is let through, else the seconds to wait.
func (s *signInTries) try(account, address string) int {
	w := httptest.NewRecorder()
	if s.start(w, account, address) {
		return 0
	}
	n, _ := strconv.Atoi(w.Header().Get("Retry-After"))
	return n
}

func TestSignInWaitGrows(t *testing.T) {
	s, forward := signInClock()
	for i := 0; i < signInTriesFree; i++ {
		if wait := s.try("eve", "1.1.1.1"); wait != 0 {
			t.Fatalf("try %d waited %d s", i+1, wait)
		}
	}
	for _, want := range []int{5, 10, 20, 40, 80, 160, 180, 180} {
		// Asking again during the wait must not make it longer.
		for i := 0; i < 3; i++ {
			if got := s.try("eve", "1.1.1.1"); got != want {
				t.Fatalf("wait of %d s, want %d", got, want)
			}
		}
		forward(time.Duration(want) * time.Second)
		if got := s.try("eve", "1.1.1.1"); got != 0 {
			t.Fatalf("still waiting %d s after the %d s", got, want)
		}
	}
	forward(signInTriesForget)
	for i := 0; i < signInTriesFree; i++ {
		if wait := s.try("eve", "1.1.1.1"); wait != 0 {
			t.Fatalf("the count was not forgotten: %d s", wait)
		}
	}
}

func TestSignInWaitIsPerAddressAndResets(t *testing.T) {
	s, _ := signInClock()
	for s.try("eve", "1.1.1.1") == 0 {
	}
	if s.try("eve", "2.2.2.2") != 0 {
		t.Fatal("guessing from one address held up the person at another")
	}
	if s.try("bob", "1.1.1.1") != 0 {
		t.Fatal("another account at the same address was held up")
	}
	s.right("eve", "1.1.1.1")
	for i := 0; i < signInTriesFree; i++ {
		if s.try("eve", "1.1.1.1") != 0 {
			t.Fatal("the right password did not start the count again")
		}
	}
}

func TestSignInTriesAtOnceAndMemory(t *testing.T) {
	s, _ := signInClock()
	var got atomic.Int32
	var wg sync.WaitGroup
	for i := 0; i < 40; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if s.try("eve", "1.1.1.1") == 0 {
				got.Add(1)
			}
		}()
	}
	wg.Wait()
	if got.Load() != signInTriesFree {
		t.Fatalf("40 guesses at once got %d tries, want %d", got.Load(), signInTriesFree)
	}
	for i := 0; i < signInTriesKept+100; i++ {
		s.try(strconv.Itoa(i), "1.1.1.1")
	}
	if len(s.seen) > signInTriesKept {
		t.Fatalf("%d counts held, want at most %d", len(s.seen), signInTriesKept)
	}
	if s.try("eve", "1.1.1.1") == 0 {
		t.Fatal("made-up names pushed out a running wait")
	}
}
