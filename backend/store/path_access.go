package store

import (
	"database/sql"
	"fmt"
	"strings"
)

// Access given on a folder or note is a row that names a path as text, in
// access_grants (people) and access_group_grants (groups). The files can move;
// the rows only move if someone moves them. PathAccessStore is that someone
// (T-201): without it a rename locked out everyone whose access was on the
// folder, and left rows behind that opened the next folder with the old name.
type PathAccessStore interface {
	// Follow gives every row on from, and on anything below it, the matching
	// path under to. Nothing is visible to others until Commit, so the caller
	// can move the files first and Rollback if that fails.
	Follow(ns, from, to string) (AccessTx, error)
}

// AccessTx is a change to access rows that is not final yet.
type AccessTx interface {
	// Changed is how many rows the change touches.
	Changed() int
	Commit() error
	Rollback() error
}

// PostgresPathAccessStore implements PathAccessStore against Postgres.
type PostgresPathAccessStore struct{ db *DB }

// NewPostgresPathAccessStore creates a PostgresPathAccessStore.
func NewPostgresPathAccessStore(db *DB) *PostgresPathAccessStore {
	return &PostgresPathAccessStore{db: db}
}

// accessTable is one of the two tables access rows live in.
type accessTable struct {
	name, owner string
	// follows leaves out rows a move must not take along: the service grants
	// of ask-an-agent chats, which the move handlers remove on their own.
	follows string
}

var accessTables = []accessTable{
	{name: "access_grants", owner: "user_id", follows: "label NOT LIKE 'ask-chat for %'"},
	{name: "access_group_grants", owner: "group_id", follows: "TRUE"},
}

// normPath is a stored path in the form GrantsAllow compares: with a leading
// slash. Rows written without one work, so they have to follow too. A trailing
// slash is left alone: such a row matches nothing today, and a move must not
// be what switches it on.
const normPath = `('/' || ltrim(path, '/'))`

type pgAccessTx struct {
	*sql.Tx
	changed int
}

func (t *pgAccessTx) Changed() int { return t.changed }

func (s *PostgresPathAccessStore) Follow(ns, from, to string) (AccessTx, error) {
	from, to = "/"+strings.Trim(from, "/"), "/"+strings.Trim(to, "/")
	if from == "/" || to == "/" {
		return nil, fmt.Errorf("access cannot follow a move of the whole workspace")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	out := &pgAccessTx{Tx: tx}
	for _, tbl := range accessTables {
		n, err := followTable(tx, tbl, ns, from, to)
		if err != nil {
			tx.Rollback()
			return nil, fmt.Errorf("%s: %w", tbl.name, err)
		}
		out.changed += n
	}
	return out, nil
}

func followTable(tx *sql.Tx, tbl accessTable, ns, from, to string) (int, error) {
	// starts_with, not LIKE: % and _ in a folder name are plain characters.
	rows, err := tx.Query(fmt.Sprintf(`SELECT id, %[1]s, %[2]s, permission FROM %[3]s
		WHERE namespace = $1 AND (%[2]s = $2 OR starts_with(%[2]s, $2 || '/')) AND %[4]s
		ORDER BY id FOR UPDATE`, tbl.owner, normPath, tbl.name, tbl.follows), ns, from)
	if err != nil {
		return 0, err
	}
	type row struct {
		id, owner int
		path      string
		perm      string
	}
	var found []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.id, &r.owner, &r.path, &r.perm); err != nil {
			rows.Close()
			return 0, err
		}
		found = append(found, r)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	for _, r := range found {
		path := to + strings.TrimPrefix(r.path, from)
		// One row per owner and path. Two can meet when only letter case
		// changes, or when one was stored without its leading slash: both
		// were in force for the same files, so the stronger one stays.
		var other int
		err := tx.QueryRow(fmt.Sprintf(`SELECT id FROM %s WHERE %s = $1 AND namespace = $2 AND path = $3 AND id <> $4 FOR UPDATE`,
			tbl.name, tbl.owner), r.owner, ns, path, r.id).Scan(&other)
		switch {
		case err == sql.ErrNoRows:
			_, err = tx.Exec(fmt.Sprintf(`UPDATE %s SET path = $1 WHERE id = $2`, tbl.name), path, r.id)
		case err == nil:
			if r.perm == "write" {
				if _, err := tx.Exec(fmt.Sprintf(`UPDATE %s SET permission = 'write' WHERE id = $1`, tbl.name), other); err != nil {
					return 0, err
				}
			}
			_, err = tx.Exec(fmt.Sprintf(`DELETE FROM %s WHERE id = $1`, tbl.name), r.id)
		}
		if err != nil {
			return 0, err
		}
	}
	return len(found), nil
}
