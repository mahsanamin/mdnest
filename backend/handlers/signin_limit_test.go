package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/pquerna/otp/totp"
	"golang.org/x/crypto/bcrypt"

	"github.com/mdnest/mdnest/backend/store"
)

const nginxAt = "172.18.0.9"

// limitClock is a counter that knows our nginx at nginxAt, with its own clock.
func limitClock() (*signInTries, func(time.Duration)) {
	s, forward := signInClock()
	s.lookup = func(_ context.Context, host string) ([]string, error) {
		if host != "frontend" {
			return nil, errors.New("no such host")
		}
		return []string{nginxAt}, nil
	}
	return s, forward
}

func send(fn http.HandlerFunc, peer, realIP string, body map[string]any) *httptest.ResponseRecorder {
	b, _ := json.Marshal(body)
	r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(string(b)))
	r.RemoteAddr = peer + ":4000"
	if realIP != "" {
		r.Header.Set("X-Real-IP", realIP)
	}
	w := httptest.NewRecorder()
	fn(w, r)
	return w
}

func want(t *testing.T, what string, w *httptest.ResponseRecorder, code int) {
	t.Helper()
	if w.Code != code {
		t.Fatalf("%s: %d %s, want %d", what, w.Code, w.Body.String(), code)
	}
}

func TestSignInLimit(t *testing.T) {
	h := NewAuthHandler("admin", "s3cret", "jwt-secret", t.TempDir())
	s, forward := limitClock()
	h.signIn = s
	wrong := map[string]any{"username": "admin", "password": "no"}
	right := map[string]any{"username": "admin", "password": "s3cret"}

	for i := 0; i < signInTriesFree; i++ {
		want(t, "wrong password", send(h.Login, nginxAt, "9.9.9.9", wrong), 401)
	}
	w := send(h.Login, nginxAt, "9.9.9.9", right)
	want(t, "right password during the wait", w, 429)
	if w.Header().Get("Retry-After") != "5" || !strings.Contains(w.Body.String(), "Try again in 5 seconds.") {
		t.Fatalf("the wait is not said: %q %s", w.Header().Get("Retry-After"), w.Body.String())
	}
	want(t, "another visitor of the same nginx", send(h.Login, nginxAt, "8.8.8.8", right), 200)
	forward(5 * time.Second)
	want(t, "right password after the wait", send(h.Login, nginxAt, "9.9.9.9", right), 200)
	want(t, "a wrong one after signing in", send(h.Login, nginxAt, "9.9.9.9", wrong), 401)
}

// A client that is not our nginx cannot choose its address: a new one for every
// guess does not move the limit, and somebody else's is not held up.
func TestSignInLimitIgnoresAFakedAddress(t *testing.T) {
	h := NewAuthHandler("admin", "s3cret", "jwt-secret", t.TempDir())
	h.signIn, _ = limitClock()
	wrong := map[string]any{"username": "admin", "password": "no"}
	for _, fake := range []string{"9.9.9.9", "1.0.0.1", "1.0.0.2", nginxAt, "9.9.9.9"} {
		want(t, "guess with a faked address", send(h.Login, "172.18.0.1", fake, wrong), 401)
	}
	want(t, "one more with a new faked address", send(h.Login, "172.18.0.1", "1.0.0.3", wrong), 429)
	want(t, "the person whose address was faked", send(h.Login, nginxAt, "9.9.9.9",
		map[string]any{"username": "admin", "password": "s3cret"}), 200)
}

func TestSignInAddress(t *testing.T) {
	s, _ := limitClock()
	for _, c := range []struct{ peer, header, want string }{
		{nginxAt + ":1", "9.9.9.9", "9.9.9.9"},
		{"[::ffff:" + nginxAt + "]:1", "9.9.9.9", "9.9.9.9"},
		{nginxAt + ":1", "", nginxAt},
		{nginxAt + ":1", "not an address", nginxAt},
		{"5.5.5.5:1", "9.9.9.9", "5.5.5.5"},
		{nginxAt + ":1", "2001:db8:1:2:3::4", "2001:db8:1:2::/64"},
	} {
		r := httptest.NewRequest(http.MethodPost, "/", nil)
		r.RemoteAddr = c.peer
		r.Header.Set("X-Real-IP", c.header)
		if got := s.address(r); got != c.want {
			t.Errorf("%s with %q: %s, want %s", c.peer, c.header, got, c.want)
		}
	}
	s.lookup = func(context.Context, string) ([]string, error) { return nil, errors.New("no such host") }
	r := httptest.NewRequest(http.MethodPost, "/", nil)
	r.RemoteAddr = nginxAt + ":1"
	r.Header.Set("X-Real-IP", "9.9.9.9")
	if got := s.address(r); got != nginxAt {
		t.Errorf("the header was trusted without knowing our nginx: %s", got)
	}
}

type limitUsers struct{ tempUsers }

func (u *limitUsers) GetUserByUsername(name string) (*store.User, error) {
	if name != u.user.Username {
		return nil, nil
	}
	c := u.user
	return &c, nil
}

// The code step takes from the same count, and the right password alone does
// not start it again: it would give fresh guesses at the code.
func TestSignInLimitCoversTheCode(t *testing.T) {
	hash, _ := bcrypt.GenerateFromPassword([]byte("s3cret"), bcrypt.MinCost)
	users := &limitUsers{tempUsers{user: store.User{ID: 7, Username: "eve", PasswordHash: string(hash)}}}
	key, _ := totp.Generate(totp.GenerateOpts{Issuer: "t", AccountName: "eve"})
	codes := &tempTOTP{secret: key.Secret(), enabled: true}
	auth, second := NewMultiAuthHandler(tempSecret, users, codes, false), NewTOTPHandler(tempSecret, users, codes, "t")
	s, forward := limitClock()
	auth.signIn, second.signIn = s, s

	password := func() *httptest.ResponseRecorder {
		return send(auth.Login, nginxAt, "9.9.9.9", map[string]any{"username": "eve", "password": "s3cret"})
	}
	code := func(c string) *httptest.ResponseRecorder {
		return send(second.HandleVerifyLoginTOTP, nginxAt, "9.9.9.9",
			map[string]any{"tempToken": tempTokenFor(t, users.user, "totp"), "code": c})
	}
	for i := 0; i < signInTriesFree/2; i++ {
		want(t, "password", password(), 200)
		want(t, "wrong code", code("x"), 401)
	}
	want(t, "password", password(), 200)
	good, _ := totp.GenerateCode(key.Secret(), time.Now())
	want(t, "a code during the wait", code(good), 429)
	want(t, "the password during the wait", password(), 429)
	forward(5 * time.Second)
	want(t, "the right code after the wait", code(good), 200)
	for i := 0; i < signInTriesFree; i++ {
		want(t, "a wrong code after signing in", code("x"), 401)
	}
}
