package store

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

// Real Postgres, like chat_colors_pg_test.go: the point is the SQL.

type accessWorld struct {
	t      *testing.T
	db     *DB
	ns     string
	grants *PostgresGrantStore
	groups *PostgresGroupStore
	access *PostgresPathAccessStore
}

func newAccessWorld(t *testing.T) *accessWorld {
	db := chatColorDB(t)
	return &accessWorld{t: t, db: db, ns: fmt.Sprintf("acc-%d", time.Now().UnixNano()),
		grants: NewPostgresGrantStore(db), groups: NewPostgresGroupStore(db), access: NewPostgresPathAccessStore(db)}
}

func (w *accessWorld) person(name string) int {
	w.t.Helper()
	var id int
	full := name + "-" + w.ns
	if err := w.db.QueryRow(`INSERT INTO users(email,username,password_hash) VALUES($1,$2,'x') RETURNING id`, full+"@test.local", full).Scan(&id); err != nil {
		w.t.Fatal(err)
	}
	w.t.Cleanup(func() { w.db.Exec(`DELETE FROM users WHERE id=$1`, id) })
	return id
}

func (w *accessWorld) group(name string) int {
	w.t.Helper()
	g, err := w.groups.CreateGroup(name+"-"+w.ns, "")
	if err != nil {
		w.t.Fatal(err)
	}
	w.t.Cleanup(func() { w.groups.DeleteGroup(g.ID) })
	return g.ID
}

func (w *accessWorld) give(user int, ns, path, perm string) *Grant {
	w.t.Helper()
	g, err := w.grants.CreateGrant(user, ns, path, perm, nil)
	if err != nil {
		w.t.Fatal(err)
	}
	return g
}

func (w *accessWorld) giveGroup(group int, ns, path, perm string) {
	w.t.Helper()
	if _, err := w.groups.CreateGroupGrant(group, ns, path, perm, nil); err != nil {
		w.t.Fatal(err)
	}
}

// paths lists one person's rows in ns as "path:permission".
func (w *accessWorld) paths(user int, ns string) string {
	w.t.Helper()
	gs, err := w.grants.GetGrantsForUser(user)
	if err != nil {
		w.t.Fatal(err)
	}
	var out []string
	for _, g := range gs {
		if g.Namespace == ns {
			out = append(out, g.Path+":"+g.Permission)
		}
	}
	return strings.Join(out, " ")
}

func (w *accessWorld) groupPaths(group int, ns string) string {
	w.t.Helper()
	gs, err := w.groups.ListGrantsForGroup(group)
	if err != nil {
		w.t.Fatal(err)
	}
	var out []string
	for _, g := range gs {
		if g.Namespace == ns {
			out = append(out, g.Path+":"+g.Permission)
		}
	}
	return strings.Join(out, " ")
}

func (w *accessWorld) want(what, got, want string) {
	w.t.Helper()
	if got != want {
		w.t.Errorf("%s: got %q, want %q", what, got, want)
	}
}

func (w *accessWorld) follow(from, to string) {
	w.t.Helper()
	tx, err := w.access.Follow(w.ns, from, to)
	if err != nil {
		w.t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		w.t.Fatal(err)
	}
}

func TestPostgresAccessFollowsAMove(t *testing.T) {
	w := newAccessWorld(t)
	felix, nora, sami, other := w.person("felix"), w.person("nora"), w.person("sami"), w.person("other")
	gardeners := w.group("gardeners")
	before := w.give(felix, w.ns, "/50%_Garden", "write")
	w.give(nora, w.ns, "/50%_Garden/Kräuter.md", "read")
	w.give(sami, w.ns, "50%_Garden/Beds", "read") // stored without its slash: works today
	w.give(other, w.ns, "/50%_Garden 2", "write") // only shares the start of the name
	w.give(other, w.ns, "/50xxGarden/a", "write") // what LIKE would have matched
	w.give(other, w.ns, "/", "read")
	w.give(felix, w.ns+"-b", "/50%_Garden", "read") // another workspace
	w.giveGroup(gardeners, w.ns, "/50%_Garden", "read")

	w.follow("50%_Garden", "Team/Gärten 2026")

	w.want("felix", w.paths(felix, w.ns), "/Team/Gärten 2026:write")
	w.want("nora, on a note in it", w.paths(nora, w.ns), "/Team/Gärten 2026/Kräuter.md:read")
	w.want("sami, on a folder in it", w.paths(sami, w.ns), "/Team/Gärten 2026/Beds:read")
	w.want("other", w.paths(other, w.ns), "/:read /50%_Garden 2:write /50xxGarden/a:write")
	w.want("felix elsewhere", w.paths(felix, w.ns+"-b"), "/50%_Garden:read")
	w.want("the group", w.groupPaths(gardeners, w.ns), "/Team/Gärten 2026:read")
	after, err := w.grants.GetGrant(before.ID)
	if err != nil || after == nil || !after.CreatedAt.Equal(before.CreatedAt) {
		t.Errorf("the row must stay the same row: %+v, %v", after, err)
	}
}

func TestPostgresAccessFollowIsUndoneByRollback(t *testing.T) {
	w := newAccessWorld(t)
	felix := w.person("felix")
	w.give(felix, w.ns, "/Garden", "write")
	tx, err := w.access.Follow(w.ns, "Garden", "Garden 2026")
	if err != nil {
		t.Fatal(err)
	}
	w.want("before the commit", w.paths(felix, w.ns), "/Garden:write")
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	w.want("after the rollback", w.paths(felix, w.ns), "/Garden:write")
}

// Two rows of one person can end on the same path when only letter case
// changes. That must not fail the move, and the stronger right stays.
func TestPostgresAccessFollowMergesTwoRowsOfOnePerson(t *testing.T) {
	w := newAccessWorld(t)
	felix := w.person("felix")
	w.give(felix, w.ns, "/Garden", "write")
	w.give(felix, w.ns, "/garden", "read")
	w.follow("Garden", "garden")
	w.want("felix", w.paths(felix, w.ns), "/garden:write")
}

// The service grant of an ask-an-agent chat ends with a move (the handlers
// remove it at the old path), so it must still be there to remove.
func TestPostgresAccessFollowLeavesAskChatGrants(t *testing.T) {
	w := newAccessWorld(t)
	robot, felix := w.person("robot"), w.person("felix")
	if _, err := w.grants.CreateAskChatGrant(robot, w.ns, "/Chats/ask-x.md", "write", "bot", nil); err != nil {
		t.Fatal(err)
	}
	w.give(felix, w.ns, "/Chats", "write")
	w.follow("Chats", "Rooms")
	w.want("robot", w.paths(robot, w.ns), "/Chats/ask-x.md:write")
	w.want("felix", w.paths(felix, w.ns), "/Rooms:write")
}

func TestPostgresAccessRemoveAndPutBack(t *testing.T) {
	w := newAccessWorld(t)
	felix, nora, wendy := w.person("felix"), w.person("nora"), w.person("wendy")
	gardeners := w.group("gardeners")
	g := w.give(felix, w.ns, "/Garden", "write")
	w.give(nora, w.ns, "Garden/Herbs.md", "read")
	w.give(wendy, w.ns, "/", "write")
	w.give(wendy, w.ns, "/Garden 2", "read")
	w.giveGroup(gardeners, w.ns, "/Garden/Beds", "read")

	rows, err := w.access.Remove(w.ns, "Garden")
	if err != nil || len(rows) != 3 {
		t.Fatalf("removed %d rows, %v", len(rows), err)
	}
	if rows[2].Owner != "gardeners-"+w.ns || !rows[2].Group {
		t.Errorf("the log needs the group's name: %+v", rows[2])
	}
	w.want("felix", w.paths(felix, w.ns), "")
	w.want("nora", w.paths(nora, w.ns), "")
	w.want("the group", w.groupPaths(gardeners, w.ns), "")
	w.want("wendy", w.paths(wendy, w.ns), "/:write /Garden 2:read")

	if err := w.access.PutBack(rows); err != nil {
		t.Fatal(err)
	}
	w.want("felix again", w.paths(felix, w.ns), "/Garden:write")
	w.want("nora again", w.paths(nora, w.ns), "Garden/Herbs.md:read")
	w.want("the group again", w.groupPaths(gardeners, w.ns), "/Garden/Beds:read")
	if back, _ := w.grants.GetGrant(g.ID); back == nil || !back.CreatedAt.Equal(g.CreatedAt) {
		t.Errorf("felix's row must come back as it was: %+v", back)
	}
	if _, err := w.access.Remove(w.ns, "/"); err == nil {
		t.Error("the access on a whole workspace must never be removed this way")
	}
}

func TestPostgresAccessRows(t *testing.T) {
	w := newAccessWorld(t)
	felix := w.person("felix")
	gardeners := w.group("gardeners")
	for _, p := range []string{"/", "/Team", "Team/Garden", "/Team/Garden/Herbs.md", "/Team/Gardens", "/Tea"} {
		w.give(felix, w.ns, p, "read")
	}
	w.giveGroup(gardeners, w.ns, "/Team/Garden", "write")
	rows, err := w.access.Rows(w.ns, "Team/Garden")
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, r := range rows {
		got = append(got, fmt.Sprintf("%v%s", r.Group, r.Path))
	}
	w.want("rows", strings.Join(got, " "), "false/ false/Team false/Team/Garden false/Team/Garden/Herbs.md true/Team/Garden")
}

func TestPostgresAccessSpellings(t *testing.T) {
	w := newAccessWorld(t)
	felix := w.person("felix")
	gardeners := w.group("gardeners")
	for _, p := range []string{"/Garden", "garden/Beds", "/Garden 2", "/", "/GARDENS"} {
		w.give(felix, w.ns, p, "read")
	}
	w.giveGroup(gardeners, w.ns, "/GARDEN/x.md", "read")
	got, err := w.access.Spellings(w.ns, "Garden")
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, p := range got {
		seen[p] = true
	}
	if len(got) != 3 || !seen["/Garden"] || !seen["/garden"] || !seen["/GARDEN"] {
		t.Errorf("spellings: %q", got)
	}
}
