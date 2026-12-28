package handlers

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/mdnest/mdnest/backend/firebase"
	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/store"
	"golang.org/x/crypto/bcrypt"
)

// secretsFile stores hashed credentials on disk (single mode only).
type secretsFile struct {
	Username     string `json:"username"`
	PasswordHash string `json:"password_hash"`
}

// AuthHandler handles login and credential management.
type AuthHandler struct {
	// Single mode fields
	defaultUser     string
	defaultPassword string
	secretsPath     string
	mu              sync.RWMutex
	cached          *secretsFile

	// Shared
	secret []byte
	tries  *passwordTries // wrong tries of the current password
	signIn *signInTries   // wrong tries at sign-in, shared with the code step

	// Multi mode fields (nil in single mode)
	userStore  store.UserStore
	totpStore  store.TOTPStore
	require2FA bool

	// Firebase mode (nil unless USER_PROVIDER=firebase). When set, Login
	// accepts {idToken} in addition to {username, password} — Firebase-
	// verified idTokens resolve to a local users row via UpsertFirebaseUser.
	firebaseClient *firebase.Client
	adminEmails    map[string]bool

	// passwordLoginDisabled refuses username/password on POST /api/auth/login
	// (SSO_DISABLE_PASSWORD_LOGIN, USER_PROVIDER=sso only). On a public
	// hostname the login endpoint is otherwise a password prompt on the
	// internet that bypasses the IdP. API tokens and the SSO callback don't go
	// through Login, so they are unaffected.
	passwordLoginDisabled bool
}

type loginRequest struct {
	Username   string `json:"username,omitempty"`
	Password   string `json:"password,omitempty"`
	IDToken    string `json:"idToken,omitempty"`    // Firebase ID token (USER_PROVIDER=firebase)
	RememberMe bool   `json:"rememberMe,omitempty"` // when true, issue a long-lived JWT (1y) instead of the default 30d
}

// jwtTTL returns the access-token lifetime based on the rememberMe flag.
// Default is 30 days; "remember me" bumps it to 1 year. We keep the same
// signing key and claim shape — the only thing that changes is the `exp`.
// Refresh-token / rotation isn't needed for mdnest's threat model (private
// self-hosted, small-team); long-lived tokens are an acceptable trade-off
// for the "never log me out" UX users explicitly asked for. If the device
// is compromised the user can rotate by changing their password (in
// multi-mode the password change does invalidate other sessions — see
// loginMulti).
func jwtTTL(rememberMe bool) time.Duration {
	if rememberMe {
		return 365 * 24 * time.Hour
	}
	return 30 * 24 * time.Hour
}

// ssoJWTTTL is the access-token lifetime for SSO sessions. It is deliberately
// short because the SSO token snapshots IdP group membership, which drives
// access-group authorization: a stale token keeps stale group grants until it
// expires, so this TTL bounds the window between an IdP change (e.g. removing a
// user from a group during offboarding) and its effect in mdnest. The IdP owns
// the session UX, so re-auth within an active IdP session is typically silent.
func ssoJWTTTL() time.Duration {
	return 12 * time.Hour
}

type loginResponse struct {
	Token     string `json:"token,omitempty"`
	Status    string `json:"status,omitempty"`    // "ok", "change_password_required", "totp_required"
	TempToken string `json:"tempToken,omitempty"` // short-lived token for multi-step login
}

type changePasswordRequest struct {
	CurrentPassword string `json:"currentPassword"`
	NewUsername     string `json:"newUsername"`
	NewPassword     string `json:"newPassword"`
}

// NewAuthHandler creates a new auth handler for single-user mode.
// secretsDir is where auth.json is stored (e.g. /data/secrets).
func NewAuthHandler(username, password, jwtSecret, secretsDir string) *AuthHandler {
	h := &AuthHandler{
		defaultUser:     username,
		defaultPassword: password,
		secret:          []byte(jwtSecret),
		secretsPath:     filepath.Join(secretsDir, "auth.json"),
		tries:           currentPasswordTries,
		signIn:          allSignInTries,
	}

	// Ensure secrets directory exists
	os.MkdirAll(secretsDir, 0700)

	// Load existing secrets
	h.loadSecrets()

	return h
}

// NewMultiAuthHandler creates a new auth handler for multi-user mode.
func NewMultiAuthHandler(jwtSecret string, userStore store.UserStore, totpStore store.TOTPStore, require2FA bool) *AuthHandler {
	return &AuthHandler{
		secret:     []byte(jwtSecret),
		userStore:  userStore,
		totpStore:  totpStore,
		require2FA: require2FA,
		tries:      currentPasswordTries,
		signIn:     allSignInTries,
	}
}

// SetFirebase enables the Firebase login branch on an existing multi-mode
// auth handler. adminEmails is the normalized-lowercase set of emails that
// should be promoted to admin on first Firebase claim.
func (h *AuthHandler) SetFirebase(client *firebase.Client, adminEmails map[string]bool) {
	h.firebaseClient = client
	h.adminEmails = adminEmails
}

// IsMultiMode returns true if the handler is in multi-user mode.
func (h *AuthHandler) IsMultiMode() bool {
	return h.userStore != nil
}

func (h *AuthHandler) loadSecrets() {
	data, err := os.ReadFile(h.secretsPath)
	if err != nil {
		// No secrets file — will use defaults
		h.cached = nil
		return
	}
	var sf secretsFile
	if err := json.Unmarshal(data, &sf); err != nil {
		log.Printf("warning: failed to parse %s, using defaults", h.secretsPath)
		h.cached = nil
		return
	}
	h.cached = &sf
	log.Printf("loaded credentials from %s (user: %s)", h.secretsPath, sf.Username)
}

func (h *AuthHandler) saveSecrets(sf *secretsFile) error {
	data, err := json.MarshalIndent(sf, "", "  ")
	if err != nil {
		return err
	}
	if err := os.WriteFile(h.secretsPath, data, 0600); err != nil {
		return err
	}
	h.cached = sf
	return nil
}

// checkCredentials verifies username and password in single mode.
func (h *AuthHandler) checkCredentials(username, password string) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()

	if h.cached != nil {
		// Use hashed credentials from secrets file
		usernameMatch := subtle.ConstantTimeCompare([]byte(username), []byte(h.cached.Username)) == 1
		if !usernameMatch {
			return false
		}
		err := bcrypt.CompareHashAndPassword([]byte(h.cached.PasswordHash), []byte(password))
		return err == nil
	}

	// Fall back to plaintext defaults from env/config
	usernameMatch := subtle.ConstantTimeCompare([]byte(username), []byte(h.defaultUser)) == 1
	passwordMatch := subtle.ConstantTimeCompare([]byte(password), []byte(h.defaultPassword)) == 1
	return usernameMatch && passwordMatch
}

func (h *AuthHandler) currentUsername() string {
	h.mu.RLock()
	defer h.mu.RUnlock()
	if h.cached != nil {
		return h.cached.Username
	}
	return h.defaultUser
}

// DisablePasswordLogin makes Login refuse username/password credentials.
func (h *AuthHandler) DisablePasswordLogin() {
	h.passwordLoginDisabled = true
}

// Login handles POST /api/auth/login.
func (h *AuthHandler) Login(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, `{"error":"method not allowed"}`, http.StatusMethodNotAllowed)
		return
	}

	var req loginRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, `{"error":"invalid request body"}`, http.StatusBadRequest)
		return
	}

	// Firebase branch takes precedence when an idToken is supplied. Classic
	// username+password still works alongside it — the branch is per-request,
	// not per-server — but in practice the frontend in Firebase mode never
	// sends the username form.
	if req.IDToken != "" && h.firebaseClient != nil {
		h.loginFirebase(w, r, req.IDToken, req.RememberMe)
		return
	}

	// Refused before the credentials are looked at, so a disabled endpoint
	// answers the same for a right and a wrong password and can't be used to
	// test either.
	if h.passwordLoginDisabled {
		http.Error(w, `{"error":"password login is disabled on this server; sign in with SSO or use an API token"}`, http.StatusForbidden)
		return
	}

	address := h.signIn.address(r)
	if !h.signIn.start(w, req.Username, address) {
		return
	}
	if h.IsMultiMode() {
		h.loginMulti(w, req, address)
	} else {
		h.loginSingle(w, req, address)
	}
}

// loginFirebase verifies a Firebase ID token, upserts the matching local
// users row, and proceeds through the same TOTP / blocked / token flow as
// loginMulti. Everything past the identity check is shared.
func (h *AuthHandler) loginFirebase(w http.ResponseWriter, r *http.Request, idToken string, rememberMe bool) {
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()

	verified, err := h.firebaseClient.VerifyIDToken(ctx, idToken)
	if err != nil {
		log.Printf("firebase verify failed: %v", err)
		http.Error(w, `{"error":"invalid firebase token"}`, http.StatusUnauthorized)
		return
	}
	if verified.Email == "" {
		http.Error(w, `{"error":"firebase account has no email"}`, http.StatusForbidden)
		return
	}

	user, err := h.userStore.UpsertFirebaseUser(verified.Email, verified.UID, verified.Name, h.adminEmails)
	if err != nil {
		// Treat "not invited" / uid-mismatch as forbidden rather than 500.
		log.Printf("firebase upsert failed for %s: %v", verified.Email, err)
		http.Error(w, `{"error":"account is not authorized on this server"}`, http.StatusForbidden)
		return
	}
	if user.Blocked {
		http.Error(w, `{"error":"your account has been blocked. Contact your administrator."}`, http.StatusForbidden)
		return
	}

	// Read TOTP state from whatever backing store is wired (Firestore in
	// Firebase mode), then reuse the existing temp-token / full-token flow.
	_, totpEnabled, _, err := h.totpStore.Get(user.ID)
	if err != nil {
		log.Printf("failed to read totp state for user %d: %v", user.ID, err)
		http.Error(w, `{"error":"internal error"}`, http.StatusInternalServerError)
		return
	}

	if totpEnabled {
		tempToken, err := CreateTempToken(user, h.secret, "totp")
		if err != nil {
			http.Error(w, `{"error":"failed to generate token"}`, http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(loginResponse{
			Status:    "totp_required",
			TempToken: tempToken,
		})
		return
	}

	if h.require2FA && !totpEnabled {
		tempToken, err := CreateTempToken(user, h.secret, "totp_setup")
		if err != nil {
			http.Error(w, `{"error":"failed to generate token"}`, http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(loginResponse{
			Status:    "totp_setup_required",
			TempToken: tempToken,
		})
		return
	}

	h.issueFullToken(w, user, false, rememberMe)
}

func (h *AuthHandler) loginSingle(w http.ResponseWriter, req loginRequest, address string) {
	if !h.checkCredentials(req.Username, req.Password) {
		http.Error(w, `{"error":"invalid credentials"}`, http.StatusUnauthorized)
		return
	}
	h.signIn.right(req.Username, address)

	token := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"sub": req.Username,
		"iat": time.Now().Unix(),
		"exp": time.Now().Add(jwtTTL(req.RememberMe)).Unix(),
	})

	tokenString, err := token.SignedString(h.secret)
	if err != nil {
		http.Error(w, `{"error":"failed to generate token"}`, http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(loginResponse{Token: tokenString})
}

func (h *AuthHandler) loginMulti(w http.ResponseWriter, req loginRequest, address string) {
	user, err := h.userStore.GetUserByUsername(req.Username)
	if err != nil {
		log.Printf("login error: %v", err)
		http.Error(w, `{"error":"internal error"}`, http.StatusInternalServerError)
		return
	}
	if user == nil || !store.CheckPassword(user, req.Password) {
		http.Error(w, `{"error":"invalid credentials"}`, http.StatusUnauthorized)
		return
	}

	if user.Blocked {
		http.Error(w, `{"error":"your account has been blocked. Contact your administrator."}`, http.StatusForbidden)
		return
	}

	// Check if password change is required
	if user.MustChangePassword {
		tempToken, err := CreateTempToken(user, h.secret, "change_password")
		if err != nil {
			http.Error(w, `{"error":"failed to generate token"}`, http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(loginResponse{
			Status:    "change_password_required",
			TempToken: tempToken,
		})
		return
	}

	// Consult the TOTP store — in local mode this reads the users table, in
	// Firebase mode it reads Firestore so 2FA state is shared across servers.
	_, totpEnabled, _, err := h.totpStore.Get(user.ID)
	if err != nil {
		log.Printf("failed to read totp state for user %d: %v", user.ID, err)
		http.Error(w, `{"error":"internal error"}`, http.StatusInternalServerError)
		return
	}

	if totpEnabled {
		tempToken, err := CreateTempToken(user, h.secret, "totp")
		if err != nil {
			http.Error(w, `{"error":"failed to generate token"}`, http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(loginResponse{
			Status:    "totp_required",
			TempToken: tempToken,
		})
		return
	}

	h.signIn.right(req.Username, address) // no code to guess after this

	// Check if 2FA is required by admin but user hasn't set it up yet
	if h.require2FA && !totpEnabled {
		tempToken, err := CreateTempToken(user, h.secret, "totp_setup")
		if err != nil {
			http.Error(w, `{"error":"failed to generate token"}`, http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(loginResponse{
			Status:    "totp_setup_required",
			TempToken: tempToken,
		})
		return
	}

	// No extra steps — issue full JWT
	h.issueFullToken(w, user, totpEnabled, req.RememberMe)
}

// issueFullToken mints the long-lived mdnest JWT. totpEnabled is embedded as a
// claim so the frontend/middleware can tell whether the user has 2FA set up
// without hitting the TOTP store on every request. It's informational only —
// real 2FA enforcement happens at login time, not on claim inspection.
func (h *AuthHandler) issueFullToken(w http.ResponseWriter, user *store.User, totpEnabled, rememberMe bool) {
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"sub":          user.Username,
		"user_id":      user.ID,
		"role":         user.Role,
		"totp_enabled": totpEnabled,
		"iat":          time.Now().Unix(),
		"exp":          time.Now().Add(jwtTTL(rememberMe)).Unix(),
	})

	tokenString, err := token.SignedString(h.secret)
	if err != nil {
		http.Error(w, `{"error":"failed to generate token"}`, http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(loginResponse{Token: tokenString})
}

// HandleForcedPasswordChange handles password change during first login.
// POST /api/auth/change-password-forced { tempToken, newPassword }
func (h *AuthHandler) HandleForcedPasswordChange(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, `{"error":"method not allowed"}`, http.StatusMethodNotAllowed)
		return
	}

	var req struct {
		TempToken   string `json:"tempToken"`
		NewPassword string `json:"newPassword"`
		RememberMe  bool   `json:"rememberMe,omitempty"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, `{"error":"invalid request"}`, http.StatusBadRequest)
		return
	}

	if req.NewPassword == "" {
		http.Error(w, `{"error":"new password is required"}`, http.StatusBadRequest)
		return
	}
	if passwordTooShort(w, req.NewPassword) {
		return
	}

	claims, err := parseTempToken(req.TempToken, h.secret, "change_password")
	if err != nil {
		http.Error(w, `{"error":"invalid or expired token"}`, http.StatusUnauthorized)
		return
	}

	userID := int(claims["user_id"].(float64))
	user, err := h.userStore.GetUserByID(userID)
	if err != nil || user == nil {
		http.Error(w, `{"error":"user not found"}`, http.StatusNotFound)
		return
	}
	// The step is good once: after the forced change the token (valid for
	// ten minutes) must not be able to set the password again.
	if !user.MustChangePassword {
		http.Error(w, `{"error":"invalid or expired token"}`, http.StatusUnauthorized)
		return
	}

	// Update password (also clears must_change_password)
	if err := h.userStore.UpdatePassword(userID, req.NewPassword); err != nil {
		http.Error(w, `{"error":"failed to update password"}`, http.StatusInternalServerError)
		return
	}

	log.Printf("forced password change for user: %s (id: %d)", user.Username, user.ID)

	// If 2FA is enabled (per the TOTP store, which may be Firestore), require TOTP next.
	_, totpEnabled, _, err := h.totpStore.Get(user.ID)
	if err != nil {
		log.Printf("failed to read totp state for user %d: %v", user.ID, err)
		http.Error(w, `{"error":"internal error"}`, http.StatusInternalServerError)
		return
	}
	if totpEnabled {
		tempToken, err := CreateTempToken(user, h.secret, "totp")
		if err != nil {
			http.Error(w, `{"error":"failed to generate token"}`, http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(loginResponse{
			Status:    "totp_required",
			TempToken: tempToken,
		})
		return
	}

	// 2FA required but not set up yet: the next step is forced setup, exactly
	// as at login. Issuing a session here skipped it.
	if h.require2FA {
		tempToken, err := CreateTempToken(user, h.secret, "totp_setup")
		if err != nil {
			http.Error(w, `{"error":"failed to generate token"}`, http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(loginResponse{
			Status:    "totp_setup_required",
			TempToken: tempToken,
		})
		return
	}

	// No 2FA — issue full JWT
	h.issueFullToken(w, user, false, req.RememberMe)
}

// ChangePassword handles POST /api/auth/change-password (authenticated).
func (h *AuthHandler) ChangePassword(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, `{"error":"method not allowed"}`, http.StatusMethodNotAllowed)
		return
	}

	var req changePasswordRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, `{"error":"invalid request body"}`, http.StatusBadRequest)
		return
	}

	if req.NewPassword == "" {
		http.Error(w, `{"error":"new password is required"}`, http.StatusBadRequest)
		return
	}
	if passwordTooShort(w, req.NewPassword) {
		return
	}

	if h.IsMultiMode() {
		h.changePasswordMulti(w, r, req)
	} else {
		h.changePasswordSingle(w, req)
	}
}

// MinPasswordLength is the shortest password mdnest accepts: one a person
// chooses for themselves and one an admin types for them (a new person's
// temporary password, a reset). The forms check it too; the server is the
// rule.
const MinPasswordLength = 6

// passwordTooShort writes the 400 for a password under MinPasswordLength and
// reports whether it did.
func passwordTooShort(w http.ResponseWriter, pw string) bool {
	if len([]rune(pw)) >= MinPasswordLength {
		return false
	}
	http.Error(w, `{"error":"Password must be at least `+strconv.Itoa(MinPasswordLength)+` characters"}`, http.StatusBadRequest)
	return true
}

// singleAccount stands for the one account of single mode, whatever it is
// called: its name can be changed on the same form.
const singleAccount = "single"

func (h *AuthHandler) changePasswordSingle(w http.ResponseWriter, req changePasswordRequest) {
	// Verify current password. 403, not 401: the session is fine, and the app
	// signs the person out on every 401.
	currentUser := h.currentUsername()
	if !h.tries.start(w, singleAccount) {
		return
	}
	if !h.checkCredentials(currentUser, req.CurrentPassword) {
		http.Error(w, `{"error":"current password is incorrect"}`, http.StatusForbidden)
		return
	}
	h.tries.right(singleAccount)

	// Hash new password
	hash, err := bcrypt.GenerateFromPassword([]byte(req.NewPassword), bcrypt.DefaultCost)
	if err != nil {
		http.Error(w, `{"error":"failed to hash password"}`, http.StatusInternalServerError)
		return
	}

	newUsername := req.NewUsername
	if newUsername == "" {
		newUsername = currentUser
	}

	h.mu.Lock()
	defer h.mu.Unlock()

	if err := h.saveSecrets(&secretsFile{
		Username:     newUsername,
		PasswordHash: string(hash),
	}); err != nil {
		http.Error(w, `{"error":"failed to save credentials"}`, http.StatusInternalServerError)
		return
	}

	log.Printf("credentials updated (user: %s)", newUsername)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
}

func (h *AuthHandler) changePasswordMulti(w http.ResponseWriter, r *http.Request, req changePasswordRequest) {
	uc := middleware.UserFromContext(r.Context())
	if uc == nil {
		http.Error(w, `{"error":"user context not found"}`, http.StatusInternalServerError)
		return
	}

	// Verify current password against DB. 403, not 401, as in single mode.
	user, err := h.userStore.GetUserByID(uc.ID)
	if err != nil || user == nil {
		http.Error(w, `{"error":"user not found"}`, http.StatusInternalServerError)
		return
	}
	if !h.tries.start(w, strconv.Itoa(uc.ID)) {
		return
	}
	if !store.CheckPassword(user, req.CurrentPassword) {
		http.Error(w, `{"error":"current password is incorrect"}`, http.StatusForbidden)
		return
	}
	h.tries.right(strconv.Itoa(uc.ID))

	// Update password in DB
	if err := h.userStore.UpdatePassword(uc.ID, req.NewPassword); err != nil {
		http.Error(w, `{"error":"failed to update password"}`, http.StatusInternalServerError)
		return
	}

	log.Printf("password updated for user: %s (id: %d)", uc.Username, uc.ID)

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
}
