package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"path"
	"strings"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/storage"
	"github.com/mdnest/mdnest/backend/store"
)

// PathAccess keeps the access given on folders and notes in step with the
// files when they move (T-201). Nil in single-user mode, where there is no
// access to keep: every method works on a nil receiver.
type PathAccess struct {
	rows store.PathAccessStore
	stg  storage.Storage
	// changed tells open screens to check their access again. May be nil.
	changed func()
}

// NewPathAccess builds a PathAccess. changed may be nil.
func NewPathAccess(rows store.PathAccessStore, stg storage.Storage, changed func()) *PathAccess {
	return &PathAccess{rows: rows, stg: stg, changed: changed}
}

// announce tells open screens that access changed. Call it after the people
// in a moved note were told where it went, or they are put out of it first.
func (a *PathAccess) announce(changed bool) {
	if a != nil && changed && a.changed != nil {
		a.changed()
	}
}

// clearDestination removes access rows left at a path where nothing is, before
// something with its own audience arrives there: a folder nobody else could
// read must not open to people who had access to an earlier folder of that
// name. This is final before the first file moves, so there is no moment, and
// no crash, that leaves the arrived files open to them. Hand the result to
// putBack if the move then fails.
func (a *PathAccess) clearDestination(ctx context.Context, ns, to, by string) ([]store.AccessRow, error) {
	if a == nil {
		return nil, nil
	}
	// Something is there only when a rename changes nothing but letter case,
	// and then the rows belong to the item itself.
	if _, err := a.stg.Stat(ctx, ns, to); err == nil {
		return nil, nil
	} else if !errors.Is(err, storage.ErrNotExist) {
		return nil, err
	}
	rows, err := a.removeAt(ctx, ns, diskDestination(ctx, a.stg, ns, to))
	if err != nil {
		return nil, err
	}
	logRemoved(rows, "left over from an earlier item with this name; something else was moved or copied here", by)
	return rows, nil
}

// removeAt removes the rows on p, where nothing is, and below it, in every
// letter case that has nothing there either. A disk that ignores case opens
// Garden through a row on /garden, so that row is left over as well. On a
// case-sensitive disk an existing /garden is another folder and keeps its rows.
func (a *PathAccess) removeAt(ctx context.Context, ns, p string) ([]store.AccessRow, error) {
	spellings, err := a.rows.Spellings(ns, p)
	if err != nil {
		return nil, err
	}
	var out []store.AccessRow
	for _, s := range spellings {
		if _, err := a.stg.Stat(ctx, ns, strings.Trim(s, "/")); err == nil {
			continue
		} else if !errors.Is(err, storage.ErrNotExist) {
			// Not known to be free: leaving its rows could open what arrives.
			a.putBack(ctx, ns, p, out)
			return nil, err
		}
		rows, err := a.rows.Remove(ns, s)
		if err != nil {
			a.putBack(ctx, ns, p, out)
			return nil, err
		}
		out = append(out, rows...)
	}
	return out, nil
}

// AccessNote counts the people and groups a move or a new item touches.
type AccessNote struct {
	People int `json:"people"`
	Groups int `json:"groups"`
	// Who they are, only for someone who manages the workspace's access.
	Names      []string `json:"names,omitempty"`
	GroupNames []string `json:"groupNames,omitempty"`
	// The highest path the access was given on, for the same people: the place
	// to open under Manage access.
	Path string `json:"path,omitempty"`
}

// noteFor sums up the owners of rows, each once, without the person who asks.
// It returns nil when nobody is left.
func noteFor(r *http.Request, ns string, rows []store.AccessRow) *AccessNote {
	uc := middleware.UserFromContext(r.Context())
	n := &AccessNote{}
	type owner struct {
		group bool
		id    int
	}
	seen := map[owner]bool{}
	for _, row := range rows {
		o := owner{row.Group, row.OwnerID}
		if seen[o] || (!row.Group && uc != nil && uc.ID == row.OwnerID) {
			continue
		}
		seen[o] = true
		if row.Group {
			n.Groups++
			n.GroupNames = append(n.GroupNames, row.Owner)
		} else {
			n.People++
			n.Names = append(n.Names, row.Owner)
		}
	}
	if len(seen) == 0 {
		return nil
	}
	if !managesAccess(r, ns) {
		n.Names, n.GroupNames = nil, nil
	}
	return n
}

// managesAccess reports whether the caller may see who has access in ns: a
// superadmin, or an admin of that workspace.
func managesAccess(r *http.Request, ns string) bool {
	uc := middleware.UserFromContext(r.Context())
	if uc == nil {
		return false
	}
	pc := middleware.CheckerFrom(r.Context())
	return uc.Role == "superadmin" || (pc != nil && pc.HasAdminScope(uc, ns))
}

// who is "2 people and 1 group".
func (n *AccessNote) who() string {
	count := func(k int, one, many string) string {
		if k == 1 {
			return "1 " + one
		}
		return fmt.Sprintf("%d %s", k, many)
	}
	switch {
	case n.Groups == 0:
		return count(n.People, "person", "people")
	case n.People == 0:
		return count(n.Groups, "group", "groups")
	}
	return count(n.People, "person", "people") + " and " + count(n.Groups, "group", "groups")
}

// has picks the singular or plural verb for who.
func (n *AccessNote) has(one, many string) string {
	if n.People+n.Groups == 1 {
		return one
	}
	return many
}

// onCreate is called just before something new is made at ns:rel, and returns
// who already has access to it: rows for that very path, or for a folder above
// it that does not exist either. Nil when there are none, or when rel exists.
//
// THE POLICY for such rows is here and nowhere else: they are kept, and the
// person who creates the item is told. They may be left over from a folder that
// was deleted or renamed on disk, but just as well be access given before the
// folder is made, or the access a restored note should get back. To remove them
// instead, call removeAt on the first missing folder here and return nil.
func (a *PathAccess) onCreate(r *http.Request, ns, rel string) *AccessNote {
	return a.existing(r, ns, rel, true)
}

// existing does the work for onCreate and onArrival. below says whether rows
// under rel count too.
func (a *PathAccess) existing(r *http.Request, ns, rel string, below bool) *AccessNote {
	if a == nil {
		return nil
	}
	ctx := r.Context()
	parts := strings.Split(strings.Trim(rel, "/"), "/")
	missing := ""
	for i := range parts {
		p := strings.Join(parts[:i+1], "/")
		if _, err := a.stg.Stat(ctx, ns, p); errors.Is(err, storage.ErrNotExist) {
			missing = p
			break
		} else if err != nil {
			return nil
		}
	}
	if missing == "" {
		return nil
	}
	first := "/" + diskDestination(ctx, a.stg, ns, missing)
	item := first + strings.TrimPrefix(strings.Join(parts, "/"), missing)
	rows, err := a.rows.Rows(ns, item)
	if err != nil {
		// The item is made either way; not knowing is worth a line in the log.
		log.Printf("access: checking who already has access to %s:%s: %v", ns, item, err)
		return nil
	}
	var old []store.AccessRow
	for _, row := range rows {
		if store.PathCovers(first, row.Path) && (below || store.PathCovers(row.Path, item)) {
			old = append(old, row)
		}
	}
	n := noteFor(r, ns, old)
	if n != nil && managesAccess(r, ns) {
		n.Path = old[0].Path
		for _, row := range old {
			if len(row.Path) < len(n.Path) {
				n.Path = row.Path
			}
		}
	}
	return n
}

// onArrival is onCreate for something moved or copied to ns:to. The rows on to
// and below it are removed (clearDestination); what can remain is access on a
// parent folder that the move creates.
func (a *PathAccess) onArrival(r *http.Request, ns, to string) *AccessNote {
	parent := path.Dir(strings.Trim(to, "/"))
	if parent == "." {
		return nil
	}
	return a.existing(r, ns, parent, false)
}

// addTo puts the note into a JSON answer: the counts for programs, and one
// plain sentence that the CLI prints and an agent reads.
func (n *AccessNote) addTo(answer map[string]any) map[string]any {
	if n == nil {
		return answer
	}
	answer["existingAccess"] = n
	text := n.who() + " already " + n.has("has", "have") + " access to this path, given before it was created. An admin can change that under Manage access."
	if earlier, ok := answer["accessNote"].(string); ok {
		text = earlier + " At the new place, " + text
	}
	answer["accessNote"] = text
	return answer
}

// addToStruct is addTo for an answer that is a struct.
func (n *AccessNote) addToStruct(v any) any {
	if n == nil {
		return v
	}
	data, err := json.Marshal(v)
	answer := map[string]any{}
	if err != nil || json.Unmarshal(data, &answer) != nil {
		return v
	}
	return n.addTo(answer)
}

// lostByLeaving counts who loses the access given on from, or below it, when
// it moves to another workspace. Access stops at the workspace border: with
// write access in both, anyone could otherwise bring people into a workspace
// its admins never let them into. Someone whose access at the destination
// comes from a folder above it does not lose the item.
func (a *PathAccess) lostByLeaving(r *http.Request, fromNS, from, toNS, to string) (*AccessNote, error) {
	if a == nil {
		return nil, nil
	}
	ctx := r.Context()
	src, dst := "/"+diskSpelling(ctx, a.stg, fromNS, from), "/"+diskDestination(ctx, a.stg, toNS, to)
	rows, err := a.rows.Rows(fromNS, src)
	if err != nil {
		return nil, err
	}
	there, err := a.rows.Rows(toNS, dst)
	if err != nil {
		return nil, err
	}
	type owner struct {
		group bool
		id    int
	}
	keeps := map[owner]bool{}
	for _, row := range there {
		if row.Path != dst && store.PathCovers(row.Path, dst) {
			keeps[owner{row.Group, row.OwnerID}] = true
		}
	}
	var lost []store.AccessRow
	for _, row := range rows {
		if store.PathCovers(src, row.Path) && !keeps[owner{row.Group, row.OwnerID}] {
			lost = append(lost, row)
		}
	}
	return noteFor(r, fromNS, lost), nil
}

// removeSource removes the access given on an item that has left its
// workspace. src is its spelling on the disk, taken before it moved. A folder
// that is still there keeps its access: someone added a file to it during the
// move, and the move left that file alone.
func (a *PathAccess) removeSource(ctx context.Context, ns, src, by string) bool {
	if a == nil {
		return false
	}
	if _, err := a.stg.Stat(ctx, ns, src); !errors.Is(err, storage.ErrNotExist) {
		return false
	}
	rows, err := a.removeAt(ctx, ns, src)
	if err != nil {
		// The move is done and nobody has access they should not have. What
		// stays is access on a path with nothing at it.
		log.Printf("access: %s:/%s moved to another workspace, but the access given on it could not be removed: %v", ns, src, err)
		return false
	}
	logRemoved(rows, "it was moved to another workspace", by)
	return len(rows) > 0
}

// putBack undoes clearDestination after a move to ns:to that failed. If files
// stayed at the destination, because undoing the move failed too, the rows stay
// removed: they would open those files.
func (a *PathAccess) putBack(ctx context.Context, ns, to string, rows []store.AccessRow) {
	if a == nil || len(rows) == 0 {
		return
	}
	if _, err := a.stg.Stat(context.WithoutCancel(ctx), ns, to); !errors.Is(err, storage.ErrNotExist) {
		log.Printf("access: the move to %s:/%s failed and left files there, so the %d access rows removed for it stay removed", ns, to, len(rows))
		a.announce(true)
		return
	}
	if err := a.rows.PutBack(rows); err != nil {
		log.Printf("access: the move failed and %d removed access rows could not be put back: %v", len(rows), err)
		return
	}
	log.Printf("access: the move failed, so the %d access rows removed for it were put back", len(rows))
}

// logRemoved writes one line per removed row to the server log, which is where
// mdnest keeps its record of admin actions (`mdnest-server logs backend`).
func logRemoved(rows []store.AccessRow, why, by string) {
	for _, r := range rows {
		kind := "user"
		if r.Group {
			kind = "group"
		}
		log.Printf("access removed: %s %q no longer has %q on %q in workspace %q (%s, by %q)", kind, r.Owner, r.Permission, r.Path, r.Namespace, why, by)
	}
}

// diskDestination is to with its parent folders spelled as they are on the
// disk.
func diskDestination(ctx context.Context, stg storage.Storage, ns, to string) string {
	return path.Join(diskSpelling(ctx, stg, ns, path.Dir(to)), path.Base(to))
}

// renameWithAccess renames from to to inside one workspace and takes the
// access along. It reports whether any access changed.
//
// Files and Postgres cannot share one transaction, so the order is: change the
// rows (after clearDestination), move the files, make the row change final. A failed rename undoes the
// rows; a failed commit moves the files back. If the server dies between the
// rename and the commit, the rows still name the old path: people are locked
// out of the new one, and nobody is let in (docs/security.md).
func renameWithAccess(ctx context.Context, stg storage.Storage, a *PathAccess, ns, from, to, by string) (changed bool, err error) {
	if a == nil {
		return false, stg.Rename(ctx, ns, from, to)
	}
	// Rows are matched by exact spelling, and a disk that ignores letter case
	// opens "garden" as "Garden": use the names that are on the disk.
	src := diskSpelling(ctx, stg, ns, from)
	dst := diskDestination(ctx, stg, ns, to)
	removed, err := a.clearDestination(ctx, ns, to, by)
	if err != nil {
		return false, err
	}
	defer func() {
		if err != nil {
			a.putBack(ctx, ns, to, removed)
		}
	}()
	tx, err := a.rows.Follow(ns, src, dst)
	if err != nil {
		return false, err
	}
	if err := stg.Rename(ctx, ns, from, to); err != nil {
		if rbErr := tx.Rollback(); rbErr != nil {
			log.Printf("access: undo for the failed move %s:/%s -> /%s: %v", ns, src, dst, rbErr)
		}
		return false, err
	}
	if err := tx.Commit(); err != nil {
		if backErr := stg.Rename(context.WithoutCancel(ctx), ns, to, from); backErr != nil {
			log.Printf("access: %s:/%s is now /%s, but the access given on it still names the old path (%v) and the files could not be moved back (%v). Give the access again on /%s.", ns, src, dst, err, backErr, dst)
		}
		return false, err
	}
	return tx.Changed() > 0 || len(removed) > 0, nil
}

// diskSpelling returns p with every part that exists spelled as it is on the
// disk. An exact match wins. Another letter case counts only when the disk
// itself treats it as the same name; otherwise it is a different item.
func diskSpelling(ctx context.Context, stg storage.Storage, ns, p string) string {
	p = strings.Trim(p, "/")
	if p == "" || p == "." {
		return ""
	}
	parts, dir := strings.Split(p, "/"), ""
	for i, part := range parts {
		entries, err := stg.ReadDir(ctx, ns, dir)
		if err != nil {
			return path.Join(dir, strings.Join(parts[i:], "/"))
		}
		exact, folded := false, ""
		for _, e := range entries {
			if e.Name == part {
				exact = true
				break
			}
			if strings.EqualFold(e.Name, part) {
				folded = e.Name
			}
		}
		if !exact && folded != "" {
			if _, err := stg.Stat(ctx, ns, path.Join(dir, part)); err == nil {
				part = folded
			}
		}
		dir = path.Join(dir, part)
	}
	return dir
}

// otherItemInCase reports whether to exists as an item of its own whose name
// differs from from only in letter case. On a disk that ignores case, to is
// from itself and this is false.
func otherItemInCase(ctx context.Context, stg storage.Storage, ns, from, to string) bool {
	if from == to || !strings.EqualFold(from, to) {
		return false
	}
	if _, err := stg.Stat(ctx, ns, to); errors.Is(err, storage.ErrNotExist) {
		return false
	}
	return diskSpelling(ctx, stg, ns, to) != diskSpelling(ctx, stg, ns, from)
}
