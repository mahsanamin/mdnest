package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/mdnest/mdnest/backend/middleware"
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
	rows      map[string][]store.AccessRow // by namespace, for Rows
	spellings []string                     // more letter cases, for Spellings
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

func (f *fakeAccess) Rows(ns, _ string) ([]store.AccessRow, error) { return f.rows[ns], nil }

func (f *fakeAccess) Spellings(_, p string) ([]string, error) {
	return append([]string{p}, f.spellings...), nil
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

func crossMove(t *testing.T, stg storage.Storage, f *fakeAccess, told *int, query, role string) map[string]any {
	t.Helper()
	allow := func(*http.Request, string, string) bool { return true }
	h := NewTransferHandler(stg, DefaultTreeLimits, allow, allow, nil)
	h.SetPathAccess(NewPathAccess(f, stg, func() { *told++ }))
	req := httptest.NewRequest(http.MethodPost, "/api/transfer"+query, strings.NewReader(
		`{"mode":"move","from":{"ns":"alpha","path":"Garden"},"to":{"ns":"beta","path":"Garden"}}`))
	req = middleware.WithUser(req, &middleware.UserContext{ID: 1, Username: "wes", Role: role})
	rec := httptest.NewRecorder()
	h.HandleTransfer(rec, req)
	var out map[string]any
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &out) != nil {
		t.Fatalf("move: %d %s", rec.Code, rec.Body)
	}
	return out
}

func borderRows() map[string][]store.AccessRow {
	return map[string][]store.AccessRow{
		"alpha": {
			{OwnerID: 1, Owner: "wes", Path: "/Garden"},           // the one who moves it
			{OwnerID: 2, Owner: "felix", Path: "/Garden"},         // loses it
			{OwnerID: 2, Owner: "felix", Path: "/Garden/Beds"},    // the same person
			{OwnerID: 3, Owner: "nora", Path: "/Garden/Herbs.md"}, // loses a note in it
			{OwnerID: 4, Owner: "olga", Path: "/Garden"},          // also has beta
			{OwnerID: 5, Owner: "ann", Path: "/"},                 // was not given access on it
			{Group: true, OwnerID: 2, Owner: "gardeners", Path: "/Garden"},
		},
		"beta": {{OwnerID: 4, Owner: "olga", Path: "/"}, {OwnerID: 3, Owner: "nora", Path: "/Garden"}},
	}
}

func TestMoveToAnotherWorkspaceSaysWhoLosesAccess(t *testing.T) {
	root, stg := accessFixture(t)
	told := 0
	f := &fakeAccess{rows: borderRows()}
	out := crossMove(t, stg, f, &told, "?dryRun=1", "collaborator")
	lost, _ := out["accessLost"].(map[string]any)
	if lost["people"] != 2.0 || lost["groups"] != 1.0 || lost["names"] != nil || lost["groupNames"] != nil {
		t.Errorf("counts only, and no names, for someone who is not an admin: %v", lost)
	}
	if note, _ := out["accessNote"].(string); !strings.HasPrefix(note, "2 people and 1 group lose the access") {
		t.Errorf("note: %q", note)
	}
	wantCalls(t, f) // a dry run changes nothing

	out = crossMove(t, stg, f, &told, "?dryRun=1", "superadmin")
	if names := fmt.Sprint(out["accessLost"]); !strings.Contains(names, "[felix nora]") || !strings.Contains(names, "[gardeners]") {
		t.Errorf("an admin sees who: %s", names)
	}

	f.leftOver = oneLeftOver
	out = crossMove(t, stg, f, &told, "", "collaborator")
	wantCalls(t, f, "remove beta:Garden", "remove alpha:Garden")
	if out["accessLost"] == nil || told != 1 || exists(root, "alpha/Garden") {
		t.Errorf("answer %v, told %d times", out, told)
	}
}

// lateFile adds a file to the source folder while the copy is running, as a
// person working in it would.
type lateFile struct {
	storage.Storage
	root string
}

func (l lateFile) WriteFile(ctx context.Context, ns, p string, data []byte) error {
	os.WriteFile(filepath.Join(l.root, "alpha/Garden/late.md"), []byte("late"), 0o644)
	return l.Storage.WriteFile(ctx, ns, p, data)
}

func TestSourceThatIsStillThereKeepsItsAccess(t *testing.T) {
	root, stg := accessFixture(t)
	f, told := &fakeAccess{rows: borderRows()}, 0
	crossMove(t, lateFile{stg, root}, f, &told, "", "collaborator")
	if !exists(root, "alpha/Garden/late.md") {
		t.Fatal("the late file must survive the move")
	}
	wantCalls(t, f, "remove beta:Garden")
}

// oneWay is a storage where an item can be moved but not moved back, and a
// removed item stays.
type oneWay struct {
	storage.Storage
	renames int
}

func (o *oneWay) Rename(ctx context.Context, ns, from, to string) error {
	if o.renames++; o.renames > 1 {
		return errors.New("disk says no")
	}
	return o.Storage.Rename(ctx, ns, from, to)
}

// The files are at the new name and cannot go back. Putting the old rows back
// would open them to people who never had access to them.
func TestLeftOverAccessStaysRemovedWhenTheFilesStay(t *testing.T) {
	root, stg := accessFixture(t)
	f, told := &fakeAccess{leftOver: oneLeftOver, commitErr: errors.New("database is gone")}, 0
	moveWith(&oneWay{Storage: stg}, f, &told, "ns=alpha&from=Garden&to=Plot")
	if !exists(root, "alpha/Plot/Herbs.md") {
		t.Fatal("this test needs the files to stay at the new name")
	}
	wantCalls(t, f, "remove alpha:Plot", "follow alpha:Garden -> Plot", "commit")
}

func TestLeftOverAccessInAnotherLetterCase(t *testing.T) {
	root, stg := accessFixture(t)
	f, told := &fakeAccess{spellings: []string{"/PLOT", "/team"}}, 0
	os.Mkdir(filepath.Join(root, "alpha/team"), 0o755) // exists (or is Team itself): its rows are its own
	moveWith(stg, f, &told, "ns=alpha&from=Garden&to=Plot")
	wantCalls(t, f, "remove alpha:Plot", "remove alpha:/PLOT", "follow alpha:Garden -> Plot", "commit")
}

// create posts to a handler as wes and returns the decoded answer.
func create(t *testing.T, handle http.HandlerFunc, url, body, role string) map[string]any {
	t.Helper()
	req := middleware.WithUser(httptest.NewRequest(http.MethodPost, url, strings.NewReader(body)), &middleware.UserContext{ID: 1, Username: "wes", Role: role})
	rec := httptest.NewRecorder()
	handle(rec, req)
	out := map[string]any{}
	if rec.Code >= 300 || json.Unmarshal(rec.Body.Bytes(), &out) != nil {
		t.Fatalf("%s: %d %s", url, rec.Code, rec.Body)
	}
	return out
}

func oldRows() map[string][]store.AccessRow {
	return map[string][]store.AccessRow{"alpha": {
		{OwnerID: 1, Owner: "wes", Path: "/Old"}, // the creator
		{OwnerID: 5, Owner: "ann", Path: "/"},    // has the whole workspace, nothing special here
		{OwnerID: 2, Owner: "felix", Path: "/Old"},
		{Group: true, OwnerID: 2, Owner: "gardeners", Path: "/Old"},
	}}
}

func TestCreatorIsToldWhoAlreadyHasAccess(t *testing.T) {
	for name, make := range map[string]func(stg storage.Storage, a *PathAccess) (http.HandlerFunc, string){
		"folder": func(stg storage.Storage, a *PathAccess) (http.HandlerFunc, string) {
			h := NewUploadHandler(stg, nil)
			h.SetPathAccess(a)
			return h.HandleFolder, "/api/folder?ns=alpha&path=Old"
		},
		"note in a folder that is gone": func(stg storage.Storage, a *PathAccess) (http.HandlerFunc, string) {
			h := NewNoteHandler(stg)
			h.SetPathAccess(a)
			return h.Handle, "/api/note?ns=alpha&path=Old/New/n.md"
		},
		"chat": func(stg storage.Storage, a *PathAccess) (http.HandlerFunc, string) {
			h := NewChatHandler(stg, nil, nil, "", true)
			h.SetPathAccess(a)
			return h.HandleConvert, "/api/chat/convert?ns=alpha&path=Old/room.md"
		},
		"move into a parent folder it creates": func(stg storage.Storage, a *PathAccess) (http.HandlerFunc, string) {
			h := NewMoveHandler(stg)
			h.SetPathAccess(a)
			return h.HandleMove, "/api/move?ns=alpha&from=Garden&to=Old/Garden"
		},
	} {
		t.Run(name, func(t *testing.T) {
			_, stg := accessFixture(t)
			f := &fakeAccess{rows: oldRows()}
			handle, url := make(stg, NewPathAccess(f, stg, nil))
			out := create(t, handle, url, "", "superadmin")
			note, _ := out["existingAccess"].(map[string]any)
			if note["people"] != 1.0 || note["groups"] != 1.0 || fmt.Sprint(note["names"], note["groupNames"]) != "[felix] [gardeners]" || note["path"] != "/Old" {
				t.Errorf("existingAccess: %v", note)
			}
			if text, _ := out["accessNote"].(string); !strings.HasPrefix(text, "1 person and 1 group already have access to this path") {
				t.Errorf("accessNote: %q", text)
			}
			for _, c := range f.calls {
				if c == "remove alpha:Old" {
					t.Error("access on a path must not be removed because something is made there")
				}
			}
		})
	}
}

func TestCreatorIsNotToldWithoutAReason(t *testing.T) {
	_, stg := accessFixture(t)
	h := NewNoteHandler(stg)
	h.SetPathAccess(NewPathAccess(&fakeAccess{rows: map[string][]store.AccessRow{"alpha": {
		{OwnerID: 2, Owner: "felix", Path: "/Garden"},    // the folder is there: normal sharing
		{OwnerID: 1, Owner: "wes", Path: "/Garden/n.md"}, // the creator
	}}}, stg, nil))
	if out := create(t, h.Handle, "/api/note?ns=alpha&path=Garden/n.md", "", "collaborator"); out["existingAccess"] != nil || out["accessNote"] != nil {
		t.Errorf("answer: %v", out)
	}
	// Single-user mode has no access to speak of.
	if out := create(t, NewNoteHandler(stg).Handle, "/api/note?ns=alpha&path=Garden/m.md", "", ""); len(out) != 1 {
		t.Errorf("single mode answer: %v", out)
	}
}

func TestOnlyAnAdminIsToldTheNames(t *testing.T) {
	_, stg := accessFixture(t)
	h := NewUploadHandler(stg, nil)
	h.SetPathAccess(NewPathAccess(&fakeAccess{rows: oldRows()}, stg, nil))
	out := create(t, h.HandleFolder, "/api/folder?ns=alpha&path=Old", "", "collaborator")
	if note := fmt.Sprint(out["existingAccess"]); note != "map[groups:1 people:1]" {
		t.Errorf("counts only: %s", note)
	}
}

// blindTo cannot say whether one path exists.
type blindTo struct {
	storage.Storage
	path string
}

func (b blindTo) Stat(ctx context.Context, ns, p string) (storage.FileInfo, error) {
	if p == b.path {
		return storage.FileInfo{}, errors.New("disk says no")
	}
	return b.Storage.Stat(ctx, ns, p)
}

func TestMoveStopsWhenLeftOverAccessCannotBeJudged(t *testing.T) {
	root, stg := accessFixture(t)
	f, told := &fakeAccess{leftOver: oneLeftOver, spellings: []string{"/PLOT"}}, 0
	rec := moveWith(blindTo{stg, "PLOT"}, f, &told, "ns=alpha&from=Garden&to=Plot")
	if rec.Code != http.StatusInternalServerError || !exists(root, "alpha/Garden/Herbs.md") {
		t.Errorf("the move must not happen: %d", rec.Code)
	}
	wantCalls(t, f, "remove alpha:Plot", "put back")
}
