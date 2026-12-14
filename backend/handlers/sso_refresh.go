package handlers

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/mdnest/mdnest/backend/sso"
	"github.com/mdnest/mdnest/backend/store"
)

// idpRefresher redeems an IdP refresh token (sso.Client; a fake in tests).
type idpRefresher interface {
	Refresh(ctx context.Context, refreshToken string) (*sso.VerifiedClaims, error)
}

// ssoRefresh holds the refresh sessions of the MCP OAuth bridge
// (SSO_REFRESH_MAX_AGE). nil on the handler = feature off.
type ssoRefresh struct {
	store  store.RefreshSessionStore
	idp    idpRefresher
	maxAge time.Duration
	aead   cipher.AEAD
}

// EnableRefresh lets a login handed to an allowlisted return origin (the MCP
// OAuth bridge) start a refresh session that lasts at most maxAge. The IdP's
// refresh token is encrypted with a key derived from the JWT secret, so
// rotating the secret ends every session, like it ends every JWT. An empty or
// default secret is refused: IdP refresh tokens sealed under a key anyone can
// derive are not sealed (git backup refuses the same case).
func (h *SSOHandler) EnableRefresh(s store.RefreshSessionStore, maxAge time.Duration) error {
	if secret := strings.TrimSpace(string(h.secret)); secret == "" || secret == "changeme" {
		return errors.New("MDNEST_JWT_SECRET is empty or the default, so IdP refresh tokens cannot be sealed at rest: set a high-entropy MDNEST_JWT_SECRET")
	}
	mac := hmac.New(sha256.New, h.secret)
	mac.Write([]byte("mdnest sso refresh token encryption"))
	block, err := aes.NewCipher(mac.Sum(nil))
	if err != nil {
		return err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return err
	}
	var idp idpRefresher
	if h.client != nil {
		idp = h.client
	}
	h.refresh = &ssoRefresh{store: s, idp: idp, maxAge: maxAge, aead: aead}
	return nil
}

func (r *ssoRefresh) seal(plain string) ([]byte, error) {
	nonce := make([]byte, r.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return r.aead.Seal(nonce, nonce, []byte(plain), nil), nil
}

func (r *ssoRefresh) open(sealed []byte) (string, error) {
	n := r.aead.NonceSize()
	if len(sealed) < n {
		return "", errors.New("sealed refresh token too short")
	}
	plain, err := r.aead.Open(nil, sealed[:n], sealed[n:], nil)
	return string(plain), err
}

func newRefreshToken() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return "mdnrt_" + hex.EncodeToString(b), nil
}

// startRefreshSession stores a new session for userID and returns the mdnest
// refresh token that goes to the MCP server.
func (h *SSOHandler) startRefreshSession(userID int, idpRefreshToken string) (string, error) {
	token, err := newRefreshToken()
	if err != nil {
		return "", err
	}
	sealed, err := h.refresh.seal(idpRefreshToken)
	if err != nil {
		return "", err
	}
	err = h.refresh.store.CreateRefreshSession(store.RefreshSession{
		ID:              generateID(),
		UserID:          userID,
		TokenHash:       hashToken(token),
		IdPRefreshToken: sealed,
		ExpiresAt:       time.Now().Add(h.refresh.maxAge),
	})
	return token, err
}

// errRefreshTemporary means the session is intact and the client may retry.
var errRefreshTemporary = errors.New("refresh temporarily unavailable")

// HandleRefresh renews an MCP client's token through the IdP.
// POST /api/auth/sso/refresh {"refresh_token": "..."}
// 200 {"token", "refresh_token", "expires_in"}; 400 {"error":"invalid_grant"}
// when the session is over; 503 when the IdP could not be reached.
func (h *SSOHandler) HandleRefresh(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, `{"error":"method not allowed"}`, http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		RefreshToken string `json:"refresh_token"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&req); err != nil || req.RefreshToken == "" {
		writeJSONError(w, http.StatusBadRequest, "invalid_request")
		return
	}
	token, refreshToken, err := h.refreshSession(r.Context(), req.RefreshToken)
	switch {
	case errors.Is(err, errRefreshTemporary):
		log.Printf("sso refresh: %v", err)
		writeJSONError(w, http.StatusServiceUnavailable, "temporarily_unavailable")
		return
	case err != nil:
		log.Printf("sso refresh refused: %v", err)
		writeJSONError(w, http.StatusBadRequest, "invalid_grant")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{
		"token":         token,
		"refresh_token": refreshToken,
		"expires_in":    int(ssoJWTTTL().Seconds()),
	})
}

// refreshSession checks the session and the user, renews at the IdP, rotates
// both refresh tokens and mints a new JWT. Any error but errRefreshTemporary
// has ended the session (or there was none).
func (h *SSOHandler) refreshSession(ctx context.Context, presented string) (string, string, error) {
	hash := hashToken(presented)
	sess, err := h.refresh.store.FindRefreshSession(hash)
	if err != nil {
		return "", "", fmt.Errorf("%w: %v", errRefreshTemporary, err)
	}
	if sess == nil {
		if replayed, err := h.refresh.store.EndReplayedRefreshSession(hash); err == nil && replayed {
			return "", "", errors.New("a used refresh token was presented again; session ended")
		}
		return "", "", errors.New("unknown refresh token")
	}
	end := func(reason string) (string, string, error) {
		if err := h.refresh.store.DeleteRefreshSession(sess.ID); err != nil {
			log.Printf("sso refresh: ending session %s: %v", sess.ID, err)
		}
		return "", "", fmt.Errorf("user %d: %s", sess.UserID, reason)
	}
	if time.Now().After(sess.ExpiresAt) {
		return end("session reached SSO_REFRESH_MAX_AGE")
	}
	user, err := h.userStore.GetUserByID(sess.UserID)
	if err != nil {
		return "", "", fmt.Errorf("%w: %v", errRefreshTemporary, err)
	}
	if user == nil {
		return end("user is gone")
	}
	if user.Blocked {
		return end("user is blocked")
	}
	idpToken, err := h.refresh.open(sess.IdPRefreshToken)
	if err != nil {
		return end("stored IdP token unreadable (MDNEST_JWT_SECRET changed?)")
	}
	claims, err := h.refresh.idp.Refresh(ctx, idpToken)
	if errors.Is(err, sso.ErrRefreshRefused) {
		return end(err.Error())
	}
	if err != nil {
		return "", "", fmt.Errorf("%w: %v", errRefreshTemporary, err)
	}
	if !strings.EqualFold(claims.Email, user.Email) {
		return end("the IdP now returns another email")
	}

	next, err := newRefreshToken()
	if err != nil {
		return "", "", fmt.Errorf("%w: %v", errRefreshTemporary, err)
	}
	sealed, err := h.refresh.seal(claims.RefreshToken)
	if err != nil {
		return "", "", fmt.Errorf("%w: %v", errRefreshTemporary, err)
	}
	rotated, err := h.refresh.store.RotateRefreshSession(sess.ID, hash, hashToken(next), sealed)
	if err != nil {
		return "", "", fmt.Errorf("%w: %v", errRefreshTemporary, err)
	}
	if !rotated {
		return "", "", errors.New("refresh token already used by a concurrent renewal")
	}
	if h.groupSnapshots != nil {
		if err := h.groupSnapshots.SaveOIDCGroups(user.ID, claims.Groups); err != nil {
			log.Printf("sso refresh: recording the groups of user %d: %v", user.ID, err)
		}
	}
	signed, err := h.mintToken(user, claims)
	if err != nil {
		return "", "", fmt.Errorf("%w: %v", errRefreshTemporary, err)
	}
	log.Printf("sso refresh: user_id=%d", user.ID)
	return signed, next, nil
}
