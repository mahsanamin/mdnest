package handlers

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/store"
)

// clock gives p a time the test moves by hand.
func clock(p *passwordTries) func(time.Duration) {
	var mu sync.Mutex
	now := time.Now()
	p.now = func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	return func(d time.Duration) { mu.Lock(); now = now.Add(d); mu.Unlock() }
}

func checkTriesLimit(t *testing.T, change func(current string) *httptest.ResponseRecorder, forward func(time.Duration)) {
	t.Helper()
	for i := 0; i < passwordTriesMax; i++ {
		checkWrongPasswordAnswer(t, change("guess"))
	}
	w := change("s3cret")
	if w.Code != http.StatusTooManyRequests || !strings.Contains(w.Body.String(), "Try again in 15 minutes") || w.Header().Get("Retry-After") == "" {
		t.Fatalf("after %d wrong tries the right password must wait too: %d %s", passwordTriesMax, w.Code, w.Body.String())
	}
	forward(passwordTriesWait - time.Second)
	if w = change("s3cret"); w.Code != http.StatusTooManyRequests || !strings.Contains(w.Body.String(), "in 1 minute.") {
		t.Fatalf("a second before the wait is over: %d %s", w.Code, w.Body.String())
	}
	forward(time.Second)
	if w = change("s3cret"); w.Code != http.StatusOK {
		t.Fatalf("once the wait is over: %d %s", w.Code, w.Body.String())
	}
}

func TestChangePasswordTriesSingle(t *testing.T) {
	h := NewAuthHandler("admin", "s3cret", "jwt-secret", t.TempDir())
	h.tries = newPasswordTries()
	checkTriesLimit(t, func(current string) *httptest.ResponseRecorder {
		return postChangePassword(h, nil, `{"currentPassword":"`+current+`","newPassword":"another1"}`)
	}, clock(h.tries))
}

func triesUser(t *testing.T) *tempUsers {
	t.Helper()
	hash, err := bcrypt.GenerateFromPassword([]byte("s3cret"), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	return &tempUsers{user: store.User{ID: 7, Username: "eve", PasswordHash: string(hash)}}
}

func TestChangePasswordTriesMulti(t *testing.T) {
	h := NewMultiAuthHandler("jwt-secret", triesUser(t), &tempTOTP{}, false)
	h.tries = newPasswordTries()
	uc := &middleware.UserContext{ID: 7, Username: "eve"}
	checkTriesLimit(t, func(current string) *httptest.ResponseRecorder {
		return postChangePassword(h, uc, `{"currentPassword":"`+current+`","newPassword":"another1"}`)
	}, clock(h.tries))
}

// Turning off two-factor sign-in asks for the same password, so it takes from
// the same tries.
func TestPasswordTriesCoverTurningOffTwoFactor(t *testing.T) {
	users := triesUser(t)
	auth := NewMultiAuthHandler("jwt-secret", users, &tempTOTP{}, false)
	totp := NewTOTPHandler("jwt-secret", users, &tempTOTP{}, "")
	auth.tries = newPasswordTries()
	totp.tries = auth.tries
	uc := &middleware.UserContext{ID: 7, Username: "eve"}
	disable := func(pw string) int {
		w := httptest.NewRecorder()
		totp.HandleDisableTOTP(w, middleware.WithUser(httptest.NewRequest(http.MethodPost, "/api/auth/totp/disable", strings.NewReader(`{"password":"`+pw+`"}`)), uc))
		return w.Code
	}
	for i := 0; i < passwordTriesMax; i++ {
		if code := disable("guess"); code != http.StatusUnauthorized {
			t.Fatalf("wrong password: %d", code)
		}
	}
	if code := disable("s3cret"); code != http.StatusTooManyRequests {
		t.Fatalf("turning off two-factor after the limit: %d", code)
	}
	if w := postChangePassword(auth, uc, `{"currentPassword":"s3cret","newPassword":"another1"}`); w.Code != http.StatusTooManyRequests {
		t.Fatalf("the change form after the limit: %d", w.Code)
	}
}

// The right password starts the count again; other accounts have their own;
// and guesses sent at the same time do not get more tries.
func TestPasswordTriesCount(t *testing.T) {
	p := newPasswordTries()
	try := func(who string) bool { return p.start(httptest.NewRecorder(), who) }
	for i := 0; i < passwordTriesMax-1; i++ {
		try("7")
	}
	try("7")
	p.right("7")
	var wg sync.WaitGroup
	var mu sync.Mutex
	got := 0
	for i := 0; i < 40; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if try("7") {
				mu.Lock()
				got++
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if got != passwordTriesMax {
		t.Fatalf("40 guesses at once got %d tries, want %d", got, passwordTriesMax)
	}
	if !try("8") {
		t.Fatal("another account was locked out")
	}
}
