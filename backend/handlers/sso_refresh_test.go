package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/mdnest/mdnest/backend/sso"
	"github.com/mdnest/mdnest/backend/store"
)

// fakeRefreshStore keeps sessions in memory with the SQL store's rules: the
// rotation only wins against the current hash, the previous hash is kept to
// spot a replay.
type fakeRefreshStore struct {
	byID     map[string]*store.RefreshSession
	previous map[string]string // session id -> previous token hash
	failFind bool
	// beforeRotate runs at the start of RotateRefreshSession: a renewal on
	// another replica that wins the race.
	beforeRotate func()
}

func newFakeRefreshStore() *fakeRefreshStore {
	return &fakeRefreshStore{byID: map[string]*store.RefreshSession{}, previous: map[string]string{}}
}

func (f *fakeRefreshStore) CreateRefreshSession(s store.RefreshSession) error {
	f.byID[s.ID] = &s
	return nil
}

func (f *fakeRefreshStore) FindRefreshSession(hash string) (*store.RefreshSession, error) {
	if f.failFind {
		return nil, errors.New("database down")
	}
	for _, s := range f.byID {
		if s.TokenHash == hash {
			c := *s
			return &c, nil
		}
	}
	return nil, nil
}

func (f *fakeRefreshStore) RotateRefreshSession(id, oldHash, newHash string, idp []byte) (bool, error) {
	if f.beforeRotate != nil {
		f.beforeRotate()
	}
	s, ok := f.byID[id]
	if !ok || s.TokenHash != oldHash {
		return false, nil
	}
	f.previous[id], s.TokenHash, s.IdPRefreshToken = oldHash, newHash, idp
	return true, nil
}

func (f *fakeRefreshStore) DeleteRefreshSession(id string) error {
	delete(f.byID, id)
	delete(f.previous, id)
	return nil
}

func (f *fakeRefreshStore) EndReplayedRefreshSession(hash string) (bool, error) {
	for id, prev := range f.previous {
		if prev == hash {
			f.DeleteRefreshSession(id)
			return true, nil
		}
	}
	return false, nil
}

type refreshUsers struct {
	store.UserStore
	users map[int]*store.User
}

func (u *refreshUsers) GetUserByID(id int) (*store.User, error) {
	if x, ok := u.users[id]; ok {
		c := *x
		return &c, nil
	}
	return nil, nil
}

// fakeIdP rotates its refresh tokens (rt-1 -> rt-2 ...) and returns the
// claims set by the test.
type fakeIdP struct {
	seen   []string
	claims sso.VerifiedClaims
	err    error
}

func (f *fakeIdP) Refresh(_ context.Context, rt string) (*sso.VerifiedClaims, error) {
	f.seen = append(f.seen, rt)
	if f.err != nil {
		return nil, f.err
	}
	c := f.claims
	c.RefreshToken = fmt.Sprintf("idp-rt-%d", len(f.seen)+1)
	return &c, nil
}

const refreshSecret = "test-jwt-secret"

type refreshFixture struct {
	h      *SSOHandler
	store  *fakeRefreshStore
	idp    *fakeIdP
	users  *refreshUsers
	groups *fakeOIDCGroupStore
}

func newRefreshFixture(t *testing.T) *refreshFixture {
	t.Helper()
	f := &refreshFixture{
		store:  newFakeRefreshStore(),
		idp:    &fakeIdP{claims: sso.VerifiedClaims{Email: "alice@example.com", Name: "Alice", Groups: []string{"writers"}}},
		users:  &refreshUsers{users: map[int]*store.User{7: {ID: 7, Email: "Alice@example.com", Username: "alice", Role: "collaborator"}}},
		groups: &fakeOIDCGroupStore{groups: map[int][]string{}, age: map[int]time.Duration{}},
	}
	f.h = NewSSOHandler(nil, f.users, refreshSecret, testFrontend, true, []string{"https://mcp.example.com"}, false)
	f.h.RecordGroups(f.groups)
	if err := f.h.EnableRefresh(f.store, 720*time.Hour); err != nil {
		t.Fatal(err)
	}
	f.h.refresh.idp = f.idp
	return f
}

func (f *refreshFixture) start(t *testing.T) string {
	t.Helper()
	rt, err := f.h.startRefreshSession(7, "idp-rt-1")
	if err != nil {
		t.Fatal(err)
	}
	return rt
}

func (f *refreshFixture) refresh(rt string) *httptest.ResponseRecorder {
	body, _ := json.Marshal(map[string]string{"refresh_token": rt})
	w := httptest.NewRecorder()
	f.h.HandleRefresh(w, httptest.NewRequest(http.MethodPost, "/api/auth/sso/refresh", bytes.NewReader(body)))
	return w
}

type refreshReply struct {
	Token        string `json:"token"`
	RefreshToken string `json:"refresh_token"`
	ExpiresIn    int    `json:"expires_in"`
	Error        string `json:"error"`
}

func decodeReply(t *testing.T, w *httptest.ResponseRecorder) refreshReply {
	t.Helper()
	var r refreshReply
	if err := json.Unmarshal(w.Body.Bytes(), &r); err != nil {
		t.Fatalf("body %q: %v", w.Body.String(), err)
	}
	return r
}

// A renewal goes through the IdP, rotates both refresh tokens and mints a 12 h
// JWT carrying the groups the IdP returns now, not those of the sign-in.
func TestSSORefresh_RenewsThroughTheIdP(t *testing.T) {
	f := newRefreshFixture(t)
	rt := f.start(t)
	for _, s := range f.store.byID {
		if bytes.Contains(s.IdPRefreshToken, []byte("idp-rt-1")) {
			t.Fatal("the IdP refresh token is stored in clear")
		}
	}

	w := f.refresh(rt)
	if w.Code != http.StatusOK {
		t.Fatalf("refresh: %d %s", w.Code, w.Body.String())
	}
	got := decodeReply(t, w)
	if got.RefreshToken == "" || got.RefreshToken == rt {
		t.Fatalf("refresh token not rotated: %q", got.RefreshToken)
	}
	if got.ExpiresIn != int(ssoJWTTTL().Seconds()) {
		t.Errorf("expires_in = %d", got.ExpiresIn)
	}
	claims := jwt.MapClaims{}
	if _, err := jwt.ParseWithClaims(got.Token, claims, func(*jwt.Token) (any, error) { return []byte(refreshSecret), nil }); err != nil {
		t.Fatalf("minted token: %v", err)
	}
	if claims["user_id"] != float64(7) || claims["sub"] != "alice" {
		t.Errorf("claims = %v", claims)
	}
	if g, _ := claims["groups"].([]any); len(g) != 1 || g[0] != "writers" {
		t.Errorf("groups = %v, want the IdP's current [writers]", claims["groups"])
	}
	if exp, _ := claims["exp"].(float64); time.Until(time.Unix(int64(exp), 0)) > ssoJWTTTL() {
		t.Errorf("exp beyond the SSO TTL: %v", exp)
	}
	if g := f.groups.groups[7]; len(g) != 1 || g[0] != "writers" {
		t.Errorf("group snapshot = %v, want it recorded for API tokens too", g)
	}

	// The next renewal uses the IdP's rotated token.
	f.idp.claims.Groups = nil
	w = f.refresh(got.RefreshToken)
	if w.Code != http.StatusOK {
		t.Fatalf("second refresh: %d %s", w.Code, w.Body.String())
	}
	if f.idp.seen[1] != "idp-rt-2" {
		t.Errorf("IdP got %q on the second renewal, want its rotated idp-rt-2", f.idp.seen[1])
	}
	claims = jwt.MapClaims{}
	jwt.ParseWithClaims(decodeReply(t, w).Token, claims, func(*jwt.Token) (any, error) { return []byte(refreshSecret), nil })
	if _, ok := claims["groups"]; ok {
		t.Errorf("a user who left every group still carries groups: %v", claims["groups"])
	}
}

// OAuth 2.1: a refresh token used twice means it leaked; the whole session
// ends, so the thief's rotated token stops working too.
func TestSSORefresh_ReplayEndsTheSession(t *testing.T) {
	f := newRefreshFixture(t)
	rt := f.start(t)
	next := decodeReply(t, f.refresh(rt)).RefreshToken

	w := f.refresh(rt)
	if w.Code != http.StatusBadRequest || decodeReply(t, w).Error != "invalid_grant" {
		t.Fatalf("replayed token: %d %s, want 400 invalid_grant", w.Code, w.Body.String())
	}
	if w := f.refresh(next); w.Code != http.StatusBadRequest {
		t.Fatalf("token issued before the replay still works: %d", w.Code)
	}
	if len(f.store.byID) != 0 {
		t.Errorf("session kept after a replay")
	}
}

// Every reason the session must end answers invalid_grant (the client signs
// in again) and deletes the session.
// Two renewals with the same token (two replicas, or a stolen copy): the one
// that loses the conditional rotation gets no JWT and no refresh token.
func TestSSORefresh_LosingTheRotationRaceGetsNothing(t *testing.T) {
	f := newRefreshFixture(t)
	rt := f.start(t)
	f.store.beforeRotate = func() {
		f.store.beforeRotate = nil
		for id, s := range f.store.byID {
			f.store.previous[id], s.TokenHash = s.TokenHash, hashToken("mdnrt_won_elsewhere")
		}
	}
	w := f.refresh(rt)
	reply := decodeReply(t, w)
	if w.Code != http.StatusBadRequest || reply.Error != "invalid_grant" || reply.Token != "" || reply.RefreshToken != "" {
		t.Fatalf("lost the rotation race: %d %s, want 400 invalid_grant and no token", w.Code, w.Body.String())
	}
}

func TestSSORefresh_EndsTheSession(t *testing.T) {
	cases := []struct {
		name  string
		setup func(f *refreshFixture)
	}{
		{"the IdP refuses (account disabled, sessions revoked)", func(f *refreshFixture) {
			f.idp.err = fmt.Errorf("%w: invalid_grant", sso.ErrRefreshRefused)
		}},
		{"user deleted", func(f *refreshFixture) { delete(f.users.users, 7) }},
		{"user blocked", func(f *refreshFixture) { f.users.users[7].Blocked = true }},
		{"the IdP returns another email", func(f *refreshFixture) { f.idp.claims.Email = "mallory@example.com" }},
		{"maximum age reached", func(f *refreshFixture) {
			for _, s := range f.store.byID {
				s.ExpiresAt = time.Now().Add(-time.Second)
			}
		}},
		{"MDNEST_JWT_SECRET rotated", func(f *refreshFixture) {
			f.h.secret = []byte("another secret")
			if err := f.h.EnableRefresh(f.store, time.Hour); err != nil {
				panic(err)
			}
			f.h.refresh.idp = f.idp
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newRefreshFixture(t)
			rt := f.start(t)
			tc.setup(f)
			w := f.refresh(rt)
			if w.Code != http.StatusBadRequest || decodeReply(t, w).Error != "invalid_grant" {
				t.Fatalf("got %d %s, want 400 invalid_grant", w.Code, w.Body.String())
			}
			if len(f.store.byID) != 0 {
				t.Errorf("session kept")
			}
		})
	}
}

// An IdP or database outage is not a reason to sign the user out: 503, and
// the same refresh token works once it is back.
func TestSSORefresh_TemporaryFailureKeepsTheSession(t *testing.T) {
	f := newRefreshFixture(t)
	rt := f.start(t)

	f.idp.err = errors.New("dial tcp: connection refused")
	if w := f.refresh(rt); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("IdP down: %d %s, want 503", w.Code, w.Body.String())
	}
	f.store.failFind = true
	if w := f.refresh(rt); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("database down: %d %s, want 503", w.Code, w.Body.String())
	}
	f.idp.err, f.store.failFind = nil, false
	if w := f.refresh(rt); w.Code != http.StatusOK {
		t.Fatalf("after the outage: %d %s", w.Code, w.Body.String())
	}
}

func TestSSORefresh_RejectsBadRequests(t *testing.T) {
	f := newRefreshFixture(t)
	if w := f.refresh("mdnrt_unknown"); w.Code != http.StatusBadRequest {
		t.Errorf("unknown token: %d", w.Code)
	}
	w := httptest.NewRecorder()
	f.h.HandleRefresh(w, httptest.NewRequest(http.MethodGet, "/api/auth/sso/refresh", nil))
	if w.Code != http.StatusMethodNotAllowed {
		t.Errorf("GET: %d", w.Code)
	}
	w = httptest.NewRecorder()
	f.h.HandleRefresh(w, httptest.NewRequest(http.MethodPost, "/api/auth/sso/refresh", strings.NewReader("{}")))
	if w.Code != http.StatusBadRequest {
		t.Errorf("no token: %d", w.Code)
	}
}

// Only a login handed to the MCP bridge gets a refresh token; the web UI never
// does, and nothing changes with the feature off or without an IdP token.
func TestSSOHandoff_RefreshTokenOnlyForTheBridge(t *testing.T) {
	bridge := sso.VerifiedClaims{ReturnOrigin: "https://mcp.example.com", From: "/oauth/idp-callback", RefreshToken: "idp-rt-1"}
	web := bridge
	web.ReturnOrigin, web.From = "", "/"
	noIdPToken := bridge
	noIdPToken.RefreshToken = ""

	cases := []struct {
		name        string
		claims      sso.VerifiedClaims
		enabled     bool
		wantRefresh bool
		wantBase    string
	}{
		{"bridge login", bridge, true, true, "https://mcp.example.com/oauth/idp-callback#"},
		{"web login", web, true, false, testFrontend + "/#"},
		{"feature off", bridge, false, false, "https://mcp.example.com/oauth/idp-callback#"},
		{"IdP issued no refresh token", noIdPToken, true, false, "https://mcp.example.com/oauth/idp-callback#"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newRefreshFixture(t)
			if !tc.enabled {
				f.h.refresh = nil
			}
			got := f.h.handoffURL(7, &tc.claims, "jwt")
			if !strings.HasPrefix(got, tc.wantBase) {
				t.Fatalf("handoff = %q, want prefix %q", got, tc.wantBase)
			}
			frag, _ := url.ParseQuery(got[strings.Index(got, "#")+1:])
			if frag.Get("sso_token") != "jwt" {
				t.Errorf("sso_token = %q", frag.Get("sso_token"))
			}
			rt := frag.Get("sso_refresh")
			if (rt != "") != tc.wantRefresh {
				t.Fatalf("sso_refresh = %q, want present=%v", rt, tc.wantRefresh)
			}
			if tc.wantRefresh && f.refresh(rt).Code != http.StatusOK {
				t.Errorf("the handed-off refresh token does not work")
			}
			if !tc.wantRefresh && len(f.store.byID) != 0 {
				t.Errorf("a session was stored without being handed off")
			}
		})
	}
}

// The IdP refresh tokens are sealed with a key derived from the JWT secret, so
// an empty or default secret would seal them under a key anyone can derive.
// Refresh sessions must then stay off, like git backup without a sealing key.
func TestEnableRefreshRefusesGuessableSecret(t *testing.T) {
	for _, secret := range []string{"", "changeme", "  "} {
		h := NewSSOHandler(nil, &refreshUsers{users: map[int]*store.User{}}, secret, testFrontend, true, []string{"https://mcp.example.com"}, false)
		if err := h.EnableRefresh(newFakeRefreshStore(), time.Hour); err == nil {
			t.Errorf("secret %q: refresh sessions enabled, want an error", secret)
		}
		if h.refresh != nil {
			t.Errorf("secret %q: refresh sessions on after the error", secret)
		}
	}
}
