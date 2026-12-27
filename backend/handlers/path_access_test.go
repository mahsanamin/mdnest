package handlers

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/mdnest/mdnest/backend/storage"
	"github.com/mdnest/mdnest/backend/store"
)

// fakeAccess records what a handler asks of the access rows. The SQL is
// tested in store/path_access_pg_test.go.
type fakeAccess struct {
	calls     []string
	commitErr error
	leftOver  []store.AccessRow
	removeErr error
}

func (f *fakeAccess) log(s string) { f.calls = append(f.calls, s) }

func (f *fakeAccess) Follow(ns, from, to string) (store.AccessTx, error) {
	f.log("follow " + ns + ":" + from + " -> " + to)
	return &fakeAccessTx{f}, nil
}

func (f *fakeAccess) Remove(ns, p string) ([]store.AccessRow, error) {
	f.log("remove " + ns + ":" + p)
	return f.leftOver, f.removeErr
}

func (f *fakeAccess) PutBack(rows []store.AccessRow) error {
	if len(rows) > 0 {
		f.log("put back")
	}
	return nil
}

type fakeAccessTx struct{ f *fakeAccess }

func (t *fakeAccessTx) Changed() int    { return 1 }
func (t *fakeAccessTx) Commit() error   { t.f.log("commit"); return t.f.commitErr }
func (t *fakeAccessTx) Rollback() error { t.f.log("rollback"); return nil }

// brokenRename is a storage whose rename fails.
type brokenRename struct{ storage.Storage }

func (brokenRename) Rename(context.Context, string, string, string) error {
	return errors.New("disk says no")
}

func accessFixture(t *testing.T) (string, storage.Storage) {
	t.Helper()
	root := t.TempDir()
	for _, f := range []string{"alpha/Garden/Herbs.md", "alpha/Team/t.md", "beta/b.md"} {
		p := filepath.Join(root, f)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return root, localStore(t, root)
}

func moveWith(stg storage.Storage, f *fakeAccess, announced *int, query string) *httptest.ResponseRecorder {
	h := NewMoveHandler(stg)
	h.SetPathAccess(NewPathAccess(f, stg, func() { *announced++ }))
	rec := httptest.NewRecorder()
	h.HandleMove(rec, httptest.NewRequest(http.MethodPost, "/api/move?"+query, nil))
	return rec
}

func wantCalls(t *testing.T, f *fakeAccess, want ...string) {
	t.Helper()
	if len(f.calls) != len(want) {
		t.Fatalf("access calls: got %q, want %q", f.calls, want)
	}
	for i := range want {
		if f.calls[i] != want[i] {
			t.Fatalf("access calls: got %q, want %q", f.calls, want)
		}
	}
}

func exists(root, rel string) bool {
	_, err := os.Stat(filepath.Join(root, rel))
	return err == nil
}

func TestMoveTakesAccessAlong(t *testing.T) {
	root, stg := accessFixture(t)
	f, told := &fakeAccess{}, 0
	if rec := moveWith(stg, f, &told, "ns=alpha&from=Garden&to=Team/Garden+2026"); rec.Code != http.StatusOK {
		t.Fatalf("move: %d %s", rec.Code, rec.Body)
	}
	wantCalls(t, f, "remove alpha:Team/Garden 2026", "follow alpha:Garden -> Team/Garden 2026", "commit")
	if !exists(root, "alpha/Team/Garden 2026/Herbs.md") || told != 1 {
		t.Errorf("files moved: %v, open screens told %d times", exists(root, "alpha/Team/Garden 2026/Herbs.md"), told)
	}
}

func TestFailedRenameLeavesAccessAlone(t *testing.T) {
	_, stg := accessFixture(t)
	f, told := &fakeAccess{}, 0
	if rec := moveWith(brokenRename{stg}, f, &told, "ns=alpha&from=Garden&to=Plot"); rec.Code != http.StatusInternalServerError {
		t.Fatalf("move: %d %s", rec.Code, rec.Body)
	}
	wantCalls(t, f, "remove alpha:Plot", "follow alpha:Garden -> Plot", "rollback")
	if told != 0 {
		t.Error("nothing changed, so nobody should be told")
	}
}

// Files at the new name with rows at the old one is exactly the bug, so a
// commit that fails has to bring the files back.
func TestFailedCommitMovesTheFilesBack(t *testing.T) {
	root, stg := accessFixture(t)
	f, told := &fakeAccess{commitErr: errors.New("database is gone")}, 0
	if rec := moveWith(stg, f, &told, "ns=alpha&from=Garden&to=Plot"); rec.Code != http.StatusInternalServerError {
		t.Fatalf("move: %d %s", rec.Code, rec.Body)
	}
	if !exists(root, "alpha/Garden/Herbs.md") || exists(root, "alpha/Plot") {
		t.Error("the folder must be back at its old name")
	}
}

// caseFolding behaves like a macOS disk: any letter case opens the item.
type caseFolding struct{ storage.Storage }

func (c caseFolding) Stat(ctx context.Context, ns, p string) (storage.FileInfo, error) {
	return c.Storage.Stat(ctx, ns, foldOnDisk(ctx, c.Storage, ns, p))
}
func (c caseFolding) Rename(ctx context.Context, ns, from, to string) error {
	return c.Storage.Rename(ctx, ns, foldOnDisk(ctx, c.Storage, ns, from), to)
}

func foldOnDisk(ctx context.Context, stg storage.Storage, ns, p string) string {
	entries, _ := stg.ReadDir(ctx, ns, "")
	for _, e := range entries {
		if len(e.Name) == len(p) && equalFoldASCII(e.Name, p) {
			return e.Name
		}
	}
	return p
}

func equalFoldASCII(a, b string) bool {
	for i := range a {
		if a[i]|0x20 != b[i]|0x20 {
			return false
		}
	}
	return true
}

// Rows are matched by exact spelling, so a request that spells the folder
// differently must still find them.
func TestMoveUsesTheSpellingOnTheDisk(t *testing.T) {
	_, stg := accessFixture(t)
	f, told := &fakeAccess{}, 0
	if rec := moveWith(caseFolding{stg}, f, &told, "ns=alpha&from=garden&to=Plot"); rec.Code != http.StatusOK {
		t.Fatalf("move: %d %s", rec.Code, rec.Body)
	}
	wantCalls(t, f, "remove alpha:Plot", "follow alpha:Garden -> Plot", "commit")
}

// On a case-sensitive disk "a.md" and "A.md" are two notes. Renaming one onto
// the other replaced its text and would mix the access of both.
func TestMoveOntoAnotherItemInOtherCaseIsRefused(t *testing.T) {
	root, stg := accessFixture(t)
	os.WriteFile(filepath.Join(root, "alpha/a.md"), []byte("small"), 0o644)
	os.WriteFile(filepath.Join(root, "alpha/A.md"), []byte("big"), 0o644)
	if data, _ := os.ReadFile(filepath.Join(root, "alpha/a.md")); string(data) != "small" {
		t.Skip("this disk ignores letter case")
	}
	f, told := &fakeAccess{}, 0
	if rec := moveWith(stg, f, &told, "ns=alpha&from=a.md&to=A.md"); rec.Code != http.StatusConflict {
		t.Fatalf("move: %d %s", rec.Code, rec.Body)
	}
	if data, _ := os.ReadFile(filepath.Join(root, "alpha/A.md")); string(data) != "big" {
		t.Error("the other note was overwritten")
	}
}

var oneLeftOver = []store.AccessRow{{Owner: "felix", Namespace: "alpha", Path: "/Plot", Permission: "write"}}

// A move that did not happen must leave everything as it was, the rows at the
// destination included.
func TestFailedMovePutsLeftOverAccessBack(t *testing.T) {
	root, stg := accessFixture(t)
	told := 0
	f := &fakeAccess{leftOver: oneLeftOver}
	moveWith(brokenRename{stg}, f, &told, "ns=alpha&from=Garden&to=Plot")
	wantCalls(t, f, "remove alpha:Plot", "follow alpha:Garden -> Plot", "rollback", "put back")

	f = &fakeAccess{leftOver: oneLeftOver, commitErr: errors.New("database is gone")}
	moveWith(stg, f, &told, "ns=alpha&from=Garden&to=Plot")
	wantCalls(t, f, "remove alpha:Plot", "follow alpha:Garden -> Plot", "commit", "put back")

	// No answer about the old rows: moving would risk opening the folder.
	f = &fakeAccess{removeErr: errors.New("database is gone")}
	if rec := moveWith(stg, f, &told, "ns=alpha&from=Garden&to=Plot"); rec.Code != http.StatusInternalServerError || !exists(root, "alpha/Garden/Herbs.md") {
		t.Errorf("the move must not happen: %d", rec.Code)
	}
}

// When only letter case changes, the rows at the new name are the folder's own.
func TestCaseOnlyRenameRemovesNothing(t *testing.T) {
	_, stg := accessFixture(t)
	f, told := &fakeAccess{}, 0
	if rec := moveWith(caseFolding{stg}, f, &told, "ns=alpha&from=Garden&to=garden"); rec.Code != http.StatusOK {
		t.Fatalf("move: %d %s", rec.Code, rec.Body)
	}
	wantCalls(t, f, "follow alpha:Garden -> garden", "commit")
}

func transferWith(stg storage.Storage, f *fakeAccess, told *int, body string) *httptest.ResponseRecorder {
	allow := func(*http.Request, string, string) bool { return true }
	h := NewTransferHandler(stg, DefaultTreeLimits, allow, allow, nil)
	h.SetPathAccess(NewPathAccess(f, stg, func() { *told++ }))
	rec := httptest.NewRecorder()
	h.HandleTransfer(rec, httptest.NewRequest(http.MethodPost, "/api/transfer", strings.NewReader(body)))
	return rec
}

func TestCopyClearsLeftOverAccessAtTheDestination(t *testing.T) {
	_, stg := accessFixture(t)
	f, told := &fakeAccess{leftOver: oneLeftOver}, 0
	if rec := transferWith(stg, f, &told, `{"mode":"copy","from":{"ns":"alpha","path":"Garden"},"to":{"ns":"alpha","path":"Plot"}}`); rec.Code != http.StatusOK {
		t.Fatalf("copy: %d %s", rec.Code, rec.Body)
	}
	wantCalls(t, f, "remove alpha:Plot")
	if told != 1 {
		t.Errorf("open screens told %d times", told)
	}
}
