package store

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Both stores must follow the same rules.
func checkFeatureSettingStore(t *testing.T, s, other FeatureSettingStore) {
	t.Helper()
	at := time.Date(2026, 1, 5, 10, 0, 0, 0, time.UTC)
	if all, err := s.All(); err != nil || len(all) != 0 {
		t.Fatalf("empty store: %v %v", all, err)
	}
	if err := s.Reset("chat"); err != nil {
		t.Fatalf("resetting a switch nobody saved: %v", err)
	}
	for _, on := range []bool{true, false} { // the second one replaces the first
		if err := s.Set("chat", FeatureSetting{On: on, UpdatedBy: "ann", UpdatedAt: at}); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Set("marp", FeatureSetting{On: true, UpdatedBy: "bob", UpdatedAt: at}); err != nil {
		t.Fatal(err)
	}
	// Another process reads the same thing.
	all, err := other.All()
	if err != nil {
		t.Fatal(err)
	}
	if c := all["chat"]; len(all) != 2 || c.On || c.UpdatedBy != "ann" || !c.UpdatedAt.Equal(at) || !all["marp"].On {
		t.Fatalf("got %+v", all)
	}
	for _, key := range []string{"chat", "marp"} {
		if err := other.Reset(key); err != nil {
			t.Fatal(err)
		}
	}
	if all, err := s.All(); err != nil || len(all) != 0 {
		t.Fatalf("after reset: %v %v", all, err)
	}
}

func TestFileFeatureSettings(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "features.json")
	s := NewFileFeatureSettingStore(dir)
	if _, err := s.All(); err != nil {
		t.Fatal(err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("reading created %v: a server nobody switches must get no new file", entries)
	}
	checkFeatureSettingStore(t, s, NewFileFeatureSettingStore(dir))

	if err := s.Set("chat", FeatureSetting{On: true}); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("features.json: %v %v", info, err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 1 {
		t.Fatalf("a temporary file was left behind: %v", entries)
	}

	// A damaged file is an error, and a change never overwrites it.
	if err := os.WriteFile(path, []byte("{not json"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.All(); err == nil {
		t.Fatal("a damaged file read as empty")
	}
	if err := s.Set("chat", FeatureSetting{}); err == nil {
		t.Fatal("a change replaced a file that could not be read")
	}
	if data, _ := os.ReadFile(path); string(data) != "{not json" {
		t.Fatalf("file changed to %q", data)
	}
}

func TestPostgresFeatureSettings(t *testing.T) {
	db1, db2 := chatColorDB(t), chatColorDB(t) // two pools stand in for two servers
	if _, err := db1.Exec(`DELETE FROM feature_settings`); err != nil {
		t.Fatal(err)
	}
	checkFeatureSettingStore(t, NewPostgresFeatureSettingStore(db1), NewPostgresFeatureSettingStore(db2))
}
