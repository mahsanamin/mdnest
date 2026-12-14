package store

import (
	"database/sql"
	"time"
)

// RefreshSession lets an MCP client renew its SSO token without a new sign-in.
// Only the sha256 of the mdnest refresh token is stored; the IdP's own refresh
// token is stored encrypted, and every renewal goes through the IdP with it.
type RefreshSession struct {
	ID              string
	UserID          int
	TokenHash       string
	IdPRefreshToken []byte // encrypted by the caller
	ExpiresAt       time.Time
}

// RefreshSessionStore keeps the refresh sessions (table sso_refresh_sessions).
type RefreshSessionStore interface {
	// CreateRefreshSession stores a new session and drops the expired ones.
	CreateRefreshSession(s RefreshSession) error
	// FindRefreshSession returns the session whose current token hash matches,
	// or (nil, nil).
	FindRefreshSession(tokenHash string) (*RefreshSession, error)
	// RotateRefreshSession swaps the token hash and the IdP refresh token, only
	// if oldHash is still the current one. False means another renewal won.
	RotateRefreshSession(id, oldHash, newHash string, idpRefreshToken []byte) (bool, error)
	// DeleteRefreshSession ends a session.
	DeleteRefreshSession(id string) error
	// EndReplayedRefreshSession ends the session whose previous token hash
	// matches (a refresh token used twice) and reports whether there was one.
	EndReplayedRefreshSession(tokenHash string) (bool, error)
}

// PostgresRefreshSessionStore implements RefreshSessionStore.
type PostgresRefreshSessionStore struct {
	db *DB
}

func NewPostgresRefreshSessionStore(db *DB) *PostgresRefreshSessionStore {
	return &PostgresRefreshSessionStore{db: db}
}

func (s *PostgresRefreshSessionStore) CreateRefreshSession(r RefreshSession) error {
	if _, err := s.db.Exec(`DELETE FROM sso_refresh_sessions WHERE expires_at < now()`); err != nil {
		return err
	}
	_, err := s.db.Exec(
		`INSERT INTO sso_refresh_sessions (id, user_id, token_hash, idp_refresh_token, expires_at)
		 VALUES ($1, $2, $3, $4, $5)`,
		r.ID, r.UserID, r.TokenHash, r.IdPRefreshToken, r.ExpiresAt,
	)
	return err
}

func (s *PostgresRefreshSessionStore) FindRefreshSession(tokenHash string) (*RefreshSession, error) {
	var r RefreshSession
	err := s.db.QueryRow(
		`SELECT id, user_id, token_hash, idp_refresh_token, expires_at
		 FROM sso_refresh_sessions WHERE token_hash = $1`,
		tokenHash,
	).Scan(&r.ID, &r.UserID, &r.TokenHash, &r.IdPRefreshToken, &r.ExpiresAt)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &r, nil
}

func (s *PostgresRefreshSessionStore) RotateRefreshSession(id, oldHash, newHash string, idpRefreshToken []byte) (bool, error) {
	res, err := s.db.Exec(
		`UPDATE sso_refresh_sessions
		 SET token_hash = $3, previous_token_hash = $2, idp_refresh_token = $4, last_used_at = now()
		 WHERE id = $1 AND token_hash = $2`,
		id, oldHash, newHash, idpRefreshToken,
	)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

func (s *PostgresRefreshSessionStore) DeleteRefreshSession(id string) error {
	_, err := s.db.Exec(`DELETE FROM sso_refresh_sessions WHERE id = $1`, id)
	return err
}

func (s *PostgresRefreshSessionStore) EndReplayedRefreshSession(tokenHash string) (bool, error) {
	res, err := s.db.Exec(`DELETE FROM sso_refresh_sessions WHERE previous_token_hash = $1`, tokenHash)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}
