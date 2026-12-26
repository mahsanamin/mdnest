package handlers

import (
	"fmt"
	"math"
	"net/http"
	"strconv"
	"sync"
	"time"
)

// Wrong tries of the current password an account gets in a row, and how long
// it then waits, so that Settings is not a place to guess the password from a
// signed-in session or a token. Guessing at sign-in is a separate matter.
const (
	passwordTriesMax  = 5
	passwordTriesWait = 15 * time.Minute
)

// passwordTries counts them per account, in memory: a restart forgets them,
// and with several app replicas each one counts for itself.
type passwordTries struct {
	mu   sync.Mutex
	seen map[string]*tries
	now  func() time.Time
}

type tries struct {
	n    int
	last time.Time
}

// One count for every place that asks for the current password, or each place
// would hand out its own tries.
var currentPasswordTries = newPasswordTries()

func newPasswordTries() *passwordTries {
	return &passwordTries{seen: map[string]*tries{}, now: time.Now}
}

// start takes one of account's tries and says so, or answers 429 and returns
// false when they are used up. The try is taken before the password is looked
// at, so requests sent at the same time cannot all slip through.
func (p *passwordTries) start(w http.ResponseWriter, account string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	now := p.now()
	t := p.seen[account]
	if t == nil || now.Sub(t.last) >= passwordTriesWait {
		t = &tries{}
		p.seen[account] = t
	}
	if t.n >= passwordTriesMax {
		left := passwordTriesWait - now.Sub(t.last)
		minutes := int(math.Ceil(left.Minutes()))
		unit := "minutes"
		if minutes == 1 {
			unit = "minute"
		}
		w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(left.Seconds()))))
		http.Error(w, fmt.Sprintf(`{"error":"Too many wrong passwords. Try again in %d %s."}`, minutes, unit), http.StatusTooManyRequests)
		return false
	}
	t.n++
	t.last = now
	return true
}

// right forgets account's tries: the password was the right one.
func (p *passwordTries) right(account string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.seen, account)
}
