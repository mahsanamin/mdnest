package handlers

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/store"
)

// T-076: the admin's temporary password (new person, reset) follows the same
// minimum as a password the person chooses, and the server enforces it.

// pwUsers fails the test if any password is stored.
type pwUsers struct {
	store.UserStore
	t      *testing.T
	target store.User
}

func (u pwUsers) GetUserByID(int) (*store.User, error)          { c := u.target; return &c, nil }
func (u pwUsers) GetUserByEmail(string) (*store.User, error)    { return nil, nil }
func (u pwUsers) GetUserByUsername(string) (*store.User, error) { return nil, nil }
func (u pwUsers) CreateUser(string, string, string, string, *int) (*store.User, error) {
	u.t.Fatal("a too-short temporary password was stored")
	return nil, nil
}
func (u pwUsers) AdminResetPassword(int, string) error {
	u.t.Fatal("a too-short reset password was stored")
	return nil
}

const shortPwMessage = "Password must be at least 6 characters"

func TestTemporaryPasswordNeedsTheMinimumLength(t *testing.T) {
	h := NewAdminHandler(pwUsers{t: t, target: store.User{ID: 4, Username: "noah", Role: "collaborator"}}, grantStoreStub{}, nil, nil, "local", 0)
	super := &middleware.UserContext{ID: 1, Username: "root", Role: "superadmin"}

	r := jsonRequest(http.MethodPost, "/api/admin/invite", `{"email":"n@x","username":"noah2","password":"abc"}`)
	w := serve(h.HandleInvite, middleware.WithUser(r, super))
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), shortPwMessage) {
		t.Fatalf("add person with abc: want 400 %q, got %d %s", shortPwMessage, w.Code, w.Body.String())
	}

	r = jsonRequest(http.MethodPost, "/api/admin/reset-password", `{"user_id":4,"new_password":"abc"}`)
	w = serve(h.HandleResetPassword, middleware.WithUser(r, super))
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), shortPwMessage) {
		t.Fatalf("reset to abc: want 400 %q, got %d %s", shortPwMessage, w.Code, w.Body.String())
	}
}

func TestChosenPasswordNeedsTheMinimumLength(t *testing.T) {
	u := store.User{ID: 7, Username: "eve", Role: "collaborator", MustChangePassword: true}
	users := &tempUsers{user: u}
	h := NewMultiAuthHandler(tempSecret, users, &tempTOTP{secret: "x", enabled: true}, false)
	w := postJSON(h.HandleForcedPasswordChange, "/api/auth/change-password-forced",
		map[string]any{"tempToken": tempTokenFor(t, u, "change_password"), "newPassword": "abc"})
	if w.Code != http.StatusBadRequest || users.newPassword != "" || !strings.Contains(w.Body.String(), shortPwMessage) {
		t.Fatalf("forced change to abc: want 400 %q, got %d %s", shortPwMessage, w.Code, w.Body.String())
	}
}

func jsonRequest(method, path, body string) *http.Request {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	return r
}

func serve(fn http.HandlerFunc, r *http.Request) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	fn(w, r)
	return w
}

// The rule applies only when a password is set. Someone whose password is
// already shorter (set before the rule) still signs in, and can then change
// it to one that follows the rule.
func TestExistingShortPasswordStillSignsInAndCanBeChanged(t *testing.T) {
	h := NewAuthHandler("admin", "abc", "jwt-secret", t.TempDir())
	w := postLogin(h, `{"username":"admin","password":"abc"}`)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"token"`) {
		t.Fatalf("sign in with an existing short password: %d %s", w.Code, w.Body.String())
	}
	w = serve(h.ChangePassword, jsonRequest(http.MethodPost, "/api/auth/change-password", `{"currentPassword":"abc","newPassword":"abc"}`))
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), shortPwMessage) {
		t.Fatalf("keeping the short password: want 400 %q, got %d %s", shortPwMessage, w.Code, w.Body.String())
	}
	w = serve(h.ChangePassword, jsonRequest(http.MethodPost, "/api/auth/change-password", `{"currentPassword":"abc","newPassword":"abcdef"}`))
	if w.Code != http.StatusOK {
		t.Fatalf("change to a 6-character password: %d %s", w.Code, w.Body.String())
	}
	if w := postLogin(h, `{"username":"admin","password":"abcdef"}`); w.Code != http.StatusOK {
		t.Fatalf("sign in with the new password: %d %s", w.Code, w.Body.String())
	}
}
