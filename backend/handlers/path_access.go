package handlers

import (
	"context"
	"errors"
	"log"
	"path"
	"strings"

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
	rows, err := a.rows.Remove(ns, diskDestination(ctx, a.stg, ns, to))
	if err != nil {
		return nil, err
	}
	logRemoved(rows, "left over from an earlier item with this name; something else was moved or copied here", by)
	return rows, nil
}

// putBack undoes clearDestination after a move that failed.
func (a *PathAccess) putBack(rows []store.AccessRow) {
	if a == nil || len(rows) == 0 {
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
			a.putBack(removed)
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
