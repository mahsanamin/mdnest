package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// FeatureSetting is a feature switch a superadmin saved from the Features
// screen. It overrides the ENABLE_* value of the config file until it is
// reset. A feature nobody switched has no FeatureSetting.
type FeatureSetting struct {
	On        bool      `json:"on"`
	UpdatedBy string    `json:"updated_by"`
	UpdatedAt time.Time `json:"updated_at"`
}

// FeatureSettingStore holds the saved switches of the whole server, by
// feature key. Postgres in multi mode, so every replica sees a change, and
// one JSON file in the secrets dir in single mode.
type FeatureSettingStore interface {
	All() (map[string]FeatureSetting, error)
	Set(key string, s FeatureSetting) error
	Reset(key string) error
}

// --- Postgres ---------------------------------------------------------------

// PostgresFeatureSettingStore stores switches in the feature_settings table.
type PostgresFeatureSettingStore struct {
	db *DB
}

// NewPostgresFeatureSettingStore creates a Postgres-backed store.
func NewPostgresFeatureSettingStore(db *DB) *PostgresFeatureSettingStore {
	return &PostgresFeatureSettingStore{db: db}
}

func (s *PostgresFeatureSettingStore) All() (map[string]FeatureSetting, error) {
	rows, err := s.db.Query(`SELECT key, is_on, updated_by, updated_at FROM feature_settings`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]FeatureSetting{}
	for rows.Next() {
		var key string
		var v FeatureSetting
		if err := rows.Scan(&key, &v.On, &v.UpdatedBy, &v.UpdatedAt); err != nil {
			return nil, err
		}
		out[key] = v
	}
	return out, rows.Err()
}

func (s *PostgresFeatureSettingStore) Set(key string, v FeatureSetting) error {
	_, err := s.db.Exec(`
		INSERT INTO feature_settings (key, is_on, updated_by, updated_at) VALUES ($1, $2, $3, $4)
		ON CONFLICT (key) DO UPDATE
		  SET is_on = EXCLUDED.is_on, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
		key, v.On, v.UpdatedBy, v.UpdatedAt)
	return err
}

func (s *PostgresFeatureSettingStore) Reset(key string) error {
	_, err := s.db.Exec(`DELETE FROM feature_settings WHERE key = $1`, key)
	return err
}

// --- File (single mode) ------------------------------------------------------

// FileFeatureSettingStore stores switches in features.json under the secrets
// directory, the declared volume that already holds preferences.json. The
// file does not exist until the first switch is saved, and it goes away again
// when the last one is reset.
type FileFeatureSettingStore struct {
	dir string
	mu  sync.Mutex
}

// NewFileFeatureSettingStore creates a file-backed store rooted at dir.
func NewFileFeatureSettingStore(dir string) *FileFeatureSettingStore {
	return &FileFeatureSettingStore{dir: dir}
}

func (s *FileFeatureSettingStore) path() string { return filepath.Join(s.dir, "features.json") }

func (s *FileFeatureSettingStore) read() (map[string]FeatureSetting, error) {
	out := map[string]FeatureSetting{}
	data, err := os.ReadFile(s.path())
	if errors.Is(err, fs.ErrNotExist) {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, fmt.Errorf("features.json: %w", err)
	}
	if out == nil { // the file holds a bare null
		out = map[string]FeatureSetting{}
	}
	return out, nil
}

// write replaces the file through a temporary name and a rename, so a crash
// can never leave half a file.
func (s *FileFeatureSettingStore) write(all map[string]FeatureSetting) error {
	if len(all) == 0 {
		if err := os.Remove(s.path()); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return nil
	}
	data, err := json.MarshalIndent(all, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(s.dir, 0700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(s.dir, ".features-*.tmp") // created 0600
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name()) // gone already after the rename
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), s.path())
}

func (s *FileFeatureSettingStore) All() (map[string]FeatureSetting, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.read()
}

func (s *FileFeatureSettingStore) Set(key string, v FeatureSetting) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	all, err := s.read()
	if err != nil {
		return err
	}
	all[key] = v
	return s.write(all)
}

func (s *FileFeatureSettingStore) Reset(key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	all, err := s.read()
	if err != nil {
		return err
	}
	if _, ok := all[key]; !ok {
		return nil
	}
	delete(all, key)
	return s.write(all)
}

// compile-time checks
var (
	_ FeatureSettingStore = (*PostgresFeatureSettingStore)(nil)
	_ FeatureSettingStore = (*FileFeatureSettingStore)(nil)
)
