package sso

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/oauth2"
)

// fakeIdP is the token endpoint of an IdP that answers refresh grants.
type fakeIdP struct {
	srv    *httptest.Server
	key    *rsa.PrivateKey
	status int            // HTTP status of the next answer
	body   map[string]any // answer; id_token added unless noIDToken
	claims jwt.MapClaims
	noID   bool
	got    url.Values
}

func newFakeIdP(t *testing.T) *fakeIdP {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeIdP{key: key, status: http.StatusOK}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.ParseForm()
		f.got = r.PostForm
		body := map[string]any{}
		for k, v := range f.body {
			body[k] = v
		}
		if f.status == http.StatusOK && !f.noID {
			tok := jwt.NewWithClaims(jwt.SigningMethodRS256, f.claims)
			signed, err := tok.SignedString(f.key)
			if err != nil {
				t.Error(err)
			}
			body["id_token"] = signed
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(f.status)
		json.NewEncoder(w).Encode(body)
	}))
	t.Cleanup(f.srv.Close)
	f.claims = jwt.MapClaims{
		"iss": f.srv.URL, "aud": "mdnest", "sub": "u-1",
		"exp": time.Now().Add(time.Hour).Unix(), "iat": time.Now().Unix(),
		"email": "Alice@Example.com", "email_verified": true, "name": "Alice",
		"groups": []string{"writers"},
	}
	f.body = map[string]any{"access_token": "at", "token_type": "Bearer", "expires_in": 300, "refresh_token": "idp-rt-2"}
	return f
}

func (f *fakeIdP) client() *Client {
	return &Client{
		cfg: Config{ClientID: "mdnest", GroupsClaim: "groups"},
		oauth2: &oauth2.Config{
			ClientID: "mdnest", ClientSecret: "s",
			Endpoint: oauth2.Endpoint{AuthURL: f.srv.URL + "/auth", TokenURL: f.srv.URL + "/token", AuthStyle: oauth2.AuthStyleInParams},
			Scopes:   []string{oidc.ScopeOpenID, "email", "profile"},
		},
		verifier: oidc.NewVerifier(f.srv.URL, &oidc.StaticKeySet{PublicKeys: []crypto.PublicKey{&f.key.PublicKey}}, &oidc.Config{ClientID: "mdnest"}),
	}
}

func TestRefresh_ReturnsTheIdPsCurrentClaims(t *testing.T) {
	f := newFakeIdP(t)
	vc, err := f.client().Refresh(context.Background(), "idp-rt-1")
	if err != nil {
		t.Fatal(err)
	}
	if f.got.Get("grant_type") != "refresh_token" || f.got.Get("refresh_token") != "idp-rt-1" {
		t.Errorf("IdP got %v", f.got)
	}
	if vc.Email != "alice@example.com" || vc.RefreshToken != "idp-rt-2" || len(vc.Groups) != 1 || vc.Groups[0] != "writers" {
		t.Errorf("claims = %+v", vc)
	}

	// An IdP that does not rotate keeps the token we sent.
	delete(f.body, "refresh_token")
	if vc, err := f.client().Refresh(context.Background(), "idp-rt-1"); err != nil || vc.RefreshToken != "idp-rt-1" {
		t.Errorf("non-rotating IdP: %+v %v", vc, err)
	}
}

// What ends the session (ErrRefreshRefused) and what is only an outage.
func TestRefresh_RefusedOrTemporary(t *testing.T) {
	cases := []struct {
		name    string
		setup   func(f *fakeIdP)
		refused bool
	}{
		{"invalid_grant", func(f *fakeIdP) { f.status, f.body = 400, map[string]any{"error": "invalid_grant"} }, true},
		{"401 from the IdP", func(f *fakeIdP) { f.status, f.body = 401, map[string]any{"error": "unauthorized_client"} }, true},
		{"no id_token in the answer", func(f *fakeIdP) { f.noID = true }, true},
		{"id_token for another client", func(f *fakeIdP) { f.claims["aud"] = "other" }, true},
		{"unverified email", func(f *fakeIdP) { f.claims["email_verified"] = false }, true},
		{"IdP error 500", func(f *fakeIdP) { f.status, f.body = 500, map[string]any{"error": "server_error"} }, false},
		{"IdP rate limit", func(f *fakeIdP) { f.status, f.body = 429, map[string]any{} }, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newFakeIdP(t)
			tc.setup(f)
			_, err := f.client().Refresh(context.Background(), "idp-rt-1")
			if err == nil {
				t.Fatal("no error")
			}
			if got := errors.Is(err, ErrRefreshRefused); got != tc.refused {
				t.Fatalf("refused = %v, want %v (%v)", got, tc.refused, err)
			}
		})
	}
	f := newFakeIdP(t)
	f.srv.Close()
	if _, err := f.client().Refresh(context.Background(), "idp-rt-1"); err == nil || errors.Is(err, ErrRefreshRefused) {
		t.Fatalf("unreachable IdP must be temporary, got %v", err)
	}
}

// The refresh scopes are asked for a login handed to another origin (the MCP
// bridge) only, so a web sign-in never opens an offline session at the IdP.
func TestBuildAuthURL_RefreshScopesOnlyForTheBridge(t *testing.T) {
	f := newFakeIdP(t)
	c := f.client()
	c.cfg.CookieSecret = []byte("secret")
	c.cfg.RefreshScopes = []string{"offline_access"}
	scope := func(returnOrigin string) string {
		u, _, err := c.BuildAuthURL("/", returnOrigin)
		if err != nil {
			t.Fatal(err)
		}
		p, _ := url.Parse(u)
		return p.Query().Get("scope")
	}
	if s := scope("https://mcp.example.com"); s != "openid email profile offline_access" {
		t.Errorf("bridge scope = %q", s)
	}
	if s := scope(""); strings.Contains(s, "offline_access") {
		t.Errorf("web scope = %q", s)
	}
	c.cfg.RefreshScopes = nil
	if s := scope("https://mcp.example.com"); strings.Contains(s, "offline_access") {
		t.Errorf("feature off, bridge scope = %q", s)
	}
}
