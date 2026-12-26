package handlers

import (
	"crypto/sha256"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"sync"
	"time"
)

// Wrong passwords at sign-in: this many are free, then each one makes the next
// try wait, twice as long every time. It is a slow-down and never a lock: the
// wait is short, and it belongs to the account AND the address together, so
// guessing at somebody's name does not hold them up at their own address.
const (
	signInTriesFree   = 5
	signInWaitFirst   = 5 * time.Second
	signInWaitLongest = 3 * time.Minute
	signInTriesForget = 15 * time.Minute // without a try, the count starts again
	signInTriesKept   = 50_000           // the most counts held at once
)

// signInTries is in memory: a restart forgets it, and with several app
// replicas each one counts for itself.
type signInTries struct {
	mu   sync.Mutex
	seen map[[sha256.Size]byte]*tries // hashed, so a long made-up name costs no more
	now  func() time.Time
}

func newSignInTries() *signInTries {
	return &signInTries{seen: map[[sha256.Size]byte]*tries{}, now: time.Now}
}

func signInKey(account, address string) [sha256.Size]byte {
	return sha256.Sum256([]byte(address + "\x00" + account))
}

func signInWait(wrong int) time.Duration {
	if wrong < signInTriesFree {
		return 0
	}
	wait := signInWaitFirst
	for i := signInTriesFree; i < wrong && wait < signInWaitLongest; i++ {
		wait *= 2
	}
	return min(wait, signInWaitLongest)
}

// start takes a try and says so, or answers 429 and returns false while the
// wait is running. A refused try does not make the wait longer. The try is
// taken before the password is looked at, so requests sent at the same time
// cannot all slip through.
func (s *signInTries) start(w http.ResponseWriter, account, address string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	now, key := s.now(), signInKey(account, address)
	t := s.seen[key]
	if t == nil || now.Sub(t.last) >= signInTriesForget {
		if t == nil && len(s.seen) >= signInTriesKept {
			s.makeRoom(now)
		}
		t = &tries{}
		s.seen[key] = t
	}
	if left := signInWait(t.n) - now.Sub(t.last); left > 0 {
		seconds := int(math.Ceil(left.Seconds()))
		w.Header().Set("Retry-After", strconv.Itoa(seconds))
		http.Error(w, fmt.Sprintf(`{"error":"Too many wrong passwords. Try again in %d seconds."}`, seconds), http.StatusTooManyRequests)
		return false
	}
	t.n++
	t.last = now
	return true
}

// makeRoom drops the counts that hold nobody up: made-up names must not fill the
// memory, nor push out a count that is making somebody wait. Only when all of
// them do does one of those go.
func (s *signInTries) makeRoom(now time.Time) {
	for key, t := range s.seen {
		if t.n < signInTriesFree || now.Sub(t.last) >= signInTriesForget {
			delete(s.seen, key)
		}
	}
	for key := range s.seen {
		if len(s.seen) < signInTriesKept {
			return
		}
		delete(s.seen, key)
	}
}

// right forgets the count: the password was the right one.
func (s *signInTries) right(account, address string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.seen, signInKey(account, address))
}
