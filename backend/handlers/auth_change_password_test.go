package handlers

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"golang.org/x/crypto/bcrypt"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/store"
)

// A wrong current password is refused with 403, not 401. The app reads 401 as
// "your session is over" and signs the person out, so a typing mistake in
// Settings > Password used to end the session without a word.

func postChangePassword(h *AuthHandler, uc *middleware.UserContext, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodPost, "/api/auth/change-password", strings.NewReader(body))
	if uc != nil {
		r = middleware.WithUser(r, uc)
	}
	w := httptest.NewRecorder()
	h.ChangePassword(w, r)
	return w
}

func checkWrongPasswordAnswer(t *testing.T, w *httptest.ResponseRecorder) {
	t.Helper()
	if w.Code != http.StatusForbidden {
		t.Errorf("wrong current password: want 403, got %d %s", w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), "current password is incorrect") {
		t.Errorf("the answer must say what was wrong, got %s", w.Body.String())
	}
}

func TestChangePasswordWrongCurrentSingle(t *testing.T) {
	h := NewAuthHandler("admin", "s3cret", "jwt-secret", t.TempDir())
	checkWrongPasswordAnswer(t, postChangePassword(h, nil, `{"currentPassword":"typo","newPassword":"another1"}`))
	if !h.checkCredentials("admin", "s3cret") || h.checkCredentials("admin", "another1") {
		t.Fatal("a refused change must leave the password as it was")
	}
	if w := postChangePassword(h, nil, `{"currentPassword":"s3cret","newPassword":"another1"}`); w.Code != http.StatusOK {
		t.Fatalf("the right current password must work: %d %s", w.Code, w.Body.String())
	}
	if !h.checkCredentials("admin", "another1") {
		t.Fatal("the new password was not saved")
	}
}

func TestChangePasswordWrongCurrentMulti(t *testing.T) {
	hash, err := bcrypt.GenerateFromPassword([]byte("s3cret"), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	users := &tempUsers{user: store.User{ID: 7, Username: "eve", PasswordHash: string(hash)}}
	h := NewMultiAuthHandler("jwt-secret", users, &tempTOTP{}, false)
	uc := &middleware.UserContext{ID: 7, Username: "eve"}
	checkWrongPasswordAnswer(t, postChangePassword(h, uc, `{"currentPassword":"typo","newPassword":"another1"}`))
	if users.newPassword != "" {
		t.Fatal("a refused change must not reach the store")
	}
	if w := postChangePassword(h, uc, `{"currentPassword":"s3cret","newPassword":"another1"}`); w.Code != http.StatusOK || users.newPassword != "another1" {
		t.Fatalf("the right current password must work: %d %s", w.Code, w.Body.String())
	}
}
