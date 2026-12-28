package handlers

import (
	"context"
	"crypto/sha256"
	"fmt"
	"math"
	"net"
	"net/http"
	"net/netip"
	"os"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/mdnest/mdnest/backend/store"
)

// Wrong passwords and codes at sign-in: this many are free, then each one makes the next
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

	frontend string // host name of our own nginx, see address
	lookup   func(ctx context.Context, host string) ([]string, error)
}

// One count for the password and the code step, or a wrong code would be free.
var allSignInTries = newSignInTries()

func newSignInTries() *signInTries {
	// "frontend" is the name in the compose file setup.sh writes. The Helm
	// chart sets FRONTEND_HOST.
	host := os.Getenv("FRONTEND_HOST")
	if host == "" {
		host = "frontend"
	}
	return &signInTries{seen: map[[sha256.Size]byte]*tries{}, now: time.Now, frontend: host, lookup: net.DefaultResolver.LookupHost}
}

// address is where the visitor signs in from. Our nginx passes it in X-Real-IP
// and overwrites what the visitor sent there. The backend's own port can be
// open too, so the header counts only when the connection itself comes from our
// nginx. Otherwise anyone could pick a new address for every guess, or use up
// somebody else's tries. For this limit only: nothing else may trust it.
func (s *signInTries) address(r *http.Request) string {
	peer, err := netip.ParseAddrPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	from := peer.Addr().Unmap().WithZone("")
	if real, err := netip.ParseAddr(r.Header.Get("X-Real-IP")); err == nil && s.isFrontend(r.Context(), from) {
		from = real.Unmap().WithZone("")
	}
	if from.Is6() {
		// One home or server has a whole /64 to pick addresses from.
		net64, _ := from.Prefix(64)
		return net64.String()
	}
	return from.String()
}

// isFrontend asks on every sign-in, because a restarted container can get a
// new address. When the name is not known, nobody is our nginx.
func (s *signInTries) isFrontend(ctx context.Context, from netip.Addr) bool {
	ctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	hosts, err := s.lookup(ctx, s.frontend)
	return err == nil && slices.ContainsFunc(hosts, func(h string) bool {
		a, err := netip.ParseAddr(h)
		return err == nil && a.Unmap().WithZone("") == from
	})
}

// signInAccount names the account for the count, the same way in both steps.
// A Firebase account can have no username.
func signInAccount(u *store.User) string {
	if u.Username != "" {
		return u.Username
	}
	return "#" + strconv.Itoa(u.ID)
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
		unit := "seconds"
		if seconds == 1 {
			unit = "second"
		}
		http.Error(w, fmt.Sprintf(`{"error":"Too many wrong tries. Try again in %d %s."}`, seconds, unit), http.StatusTooManyRequests)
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

// right forgets the count: the person is signed in. Not after the password
// alone when a code comes next, or whoever knows the password could sign in
// again and again for fresh guesses at the code.
func (s *signInTries) right(account, address string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.seen, signInKey(account, address))
}
