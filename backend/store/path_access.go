package store

import (
	"database/sql"
	"fmt"
	"strings"
	"time"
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
	// Rows returns every row that has to do with path: on it, on a folder
	// above it (the whole workspace included), or on anything below it.
	Rows(ns, path string) ([]AccessRow, error)
	// Remove deletes every row on path and on anything below it, and returns
	// them, for PutBack and for the log.
	Remove(ns, path string) ([]AccessRow, error)
	// Spellings returns path as the rows on it, or below it, spell it: once
	// for every letter case in use.
	Spellings(ns, path string) ([]string, error)
	// PutBack stores removed rows again, as they were.
	PutBack(rows []AccessRow) error
}

// AccessRow is one access row of a person or a group.
type AccessRow struct {
	Group      bool // the owner is a group, not a person
	OwnerID    int
	Owner      string // user name or group name, for people to read
	Namespace  string
	Path       string
	Permission string

	id        int
	grantedBy sql.NullInt64
	createdAt time.Time
	label     string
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
	ownerName   string // subquery for the owner's readable name
	label       string // the label column, or '' where there is none
	// follows leaves out rows a move must not take along: the service grants
	// of ask-an-agent chats, which the move handlers remove on their own.
	follows string
}

var accessTables = []accessTable{
	{name: "access_grants", owner: "user_id", ownerName: "(SELECT username FROM users WHERE id = user_id)", label: "label", follows: "label NOT LIKE 'ask-chat for %'"},
	{name: "access_group_grants", owner: "group_id", ownerName: "(SELECT name FROM access_groups WHERE id = group_id)", label: "''", follows: "TRUE"},
}

// normPath is a stored path in the form GrantsAllow compares: with a leading
// slash. Rows written without one work, so they have to follow too. No trailing
// slash can be here: CleanGrantPath keeps it out of new rows, Migrate corrects
// old ones, and Follow writes a trimmed path plus the end of a stored one.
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

func (s *PostgresPathAccessStore) Rows(ns, path string) ([]AccessRow, error) {
	path = "/" + strings.Trim(path, "/")
	var out []AccessRow
	for i, tbl := range accessTables {
		rows, err := s.db.Query(fmt.Sprintf(`SELECT %[1]s, COALESCE(%[2]s, ''), namespace, %[3]s, permission FROM %[4]s
			WHERE namespace = $1 AND %[5]s
			  AND (%[3]s IN ('/', $2) OR starts_with(%[3]s, $2 || '/') OR starts_with($2, %[3]s || '/'))
			ORDER BY 2, 4`, tbl.owner, tbl.ownerName, normPath, tbl.name, tbl.follows), ns, path)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", tbl.name, err)
		}
		for rows.Next() {
			r := AccessRow{Group: i == 1}
			if err := rows.Scan(&r.OwnerID, &r.Owner, &r.Namespace, &r.Path, &r.Permission); err != nil {
				rows.Close()
				return nil, err
			}
			out = append(out, r)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func (s *PostgresPathAccessStore) Remove(ns, path string) ([]AccessRow, error) {
	path = "/" + strings.Trim(path, "/")
	if path == "/" {
		return nil, fmt.Errorf("refusing to remove the access on a whole workspace")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var out []AccessRow
	for i, tbl := range accessTables {
		rows, err := tx.Query(fmt.Sprintf(`DELETE FROM %[1]s
			WHERE namespace = $1 AND (%[2]s = $2 OR starts_with(%[2]s, $2 || '/'))
			RETURNING id, %[3]s, COALESCE(%[4]s, ''), namespace, path, permission, granted_by, created_at, %[5]s`,
			tbl.name, normPath, tbl.owner, tbl.ownerName, tbl.label), ns, path)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", tbl.name, err)
		}
		for rows.Next() {
			r := AccessRow{Group: i == 1}
			if err := rows.Scan(&r.id, &r.OwnerID, &r.Owner, &r.Namespace, &r.Path, &r.Permission, &r.grantedBy, &r.createdAt, &r.label); err != nil {
				rows.Close()
				return nil, err
			}
			out = append(out, r)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	return out, tx.Commit()
}

func (s *PostgresPathAccessStore) Spellings(ns, path string) ([]string, error) {
	path = "/" + strings.Trim(path, "/")
	const q = `SELECT left(%[1]s, length($2)) FROM %[2]s
		WHERE namespace = $1 AND lower(left(%[1]s, length($2))) = lower($2)
		  AND substr(%[1]s, length($2) + 1, 1) IN ('', '/')`
	rows, err := s.db.Query(fmt.Sprintf(q, normPath, accessTables[0].name)+" UNION "+fmt.Sprintf(q, normPath, accessTables[1].name)+" ORDER BY 1", ns, path)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var p string
		if err := rows.Scan(&p); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *PostgresPathAccessStore) PutBack(rows []AccessRow) error {
	if len(rows) == 0 {
		return nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, r := range rows {
		// Access given again meanwhile wins over the old row.
		if r.Group {
			_, err = tx.Exec(`INSERT INTO access_group_grants(id, group_id, namespace, path, permission, granted_by, created_at)
				VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`, r.id, r.OwnerID, r.Namespace, r.Path, r.Permission, r.grantedBy, r.createdAt)
		} else {
			_, err = tx.Exec(`INSERT INTO access_grants(id, user_id, namespace, path, permission, granted_by, created_at, label)
				VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`, r.id, r.OwnerID, r.Namespace, r.Path, r.Permission, r.grantedBy, r.createdAt, r.label)
		}
		if err != nil {
			return err
		}
	}
	return tx.Commit()
}
