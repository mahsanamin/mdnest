package store

import (
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/mdnest/mdnest/backend/relpath"
)

// ErrGrantPath refuses access on a path that no note or folder can have.
var ErrGrantPath = errors.New("path must name a folder or a note, or be / for the whole namespace")

// CleanGrantPath returns the one spelling a path is stored in when access is
// given on it: "/Garden/" and "Garden" become "/Garden", empty becomes "/".
// PathCovers compares text, so a row spelled any other way can match nothing.
// Only "/" and empty mean the whole namespace: "//" is refused, never widened
// to it, and so is a path with a "." or ".." segment or a reserved name.
func CleanGrantPath(p string) (string, error) {
	if p == "" || p == "/" {
		return "/", nil
	}
	rel := strings.Trim(p, "/")
	for _, seg := range strings.Split(rel, "/") {
		if seg == "." || seg == ".." {
			return "", ErrGrantPath
		}
	}
	clean, ok := relpath.Clean(rel)
	if !ok {
		return "", ErrGrantPath
	}
	return "/" + clean, nil
}

// Grant represents a row in the access_grants table.
type Grant struct {
	ID         int
	UserID     int
	Namespace  string
	Path       string // "/" = full namespace, "/subdir" = scoped
	Permission string // "read" or "write"
	GrantedBy  *int
	CreatedAt  time.Time
	Label      string
}

// GrantWithUser is a grant with the associated username for display.
type GrantWithUser struct {
	Grant
	Username string
}

// GrantStore defines access grant operations.
type GrantStore interface {
	CreateGrant(userID int, namespace, path, permission string, grantedBy *int) (*Grant, error)
	UpdateGrantPermission(id int, permission string) error
	DeleteGrant(id int) error
	DeleteGrantsForNamespace(namespace string) (int64, error)
	GetGrant(id int) (*Grant, error)
	GetGrantsForUser(userID int) ([]Grant, error)
	GetGrantsForNamespace(namespace string) ([]Grant, error)
	GetGrantsForPath(namespace, path string) ([]GrantWithUser, error)
	ListAllGrants() ([]GrantWithUser, error)
	CheckAccess(userID int, namespace, path, requiredPermission string) bool
	GetAccessibleNamespaces(userID int) ([]string, error)
}

// PostgresGrantStore implements GrantStore against a Postgres database.
type PostgresGrantStore struct {
	db *DB
	// memberGroupsWindow is how long the IdP groups of a person's last SSO
	// login count for the namespace member list (see UsersForNamespace).
	memberGroupsWindow time.Duration
}

// NewPostgresGrantStore creates a new PostgresGrantStore.
func NewPostgresGrantStore(db *DB) *PostgresGrantStore {
	return &PostgresGrantStore{db: db, memberGroupsWindow: MemberGroupsWindow(0)}
}

// DefaultMemberGroupsWindow is how long the IdP groups recorded at a person's
// last SSO login keep them on a namespace's member list. mdnest cannot ask
// the IdP who is in a group; it only sees the groups in each login. A browser
// session carries them for 12 hours, but a teammate who signs in every few
// days must not drop off the assignee and chat pickers in between, while
// someone removed from the group (or from the company) never signs in again
// and must not stay listed forever. 30 days covers both.
const DefaultMemberGroupsWindow = 30 * 24 * time.Hour

// MemberGroupsWindow returns the member-list window for a given
// API_TOKEN_GROUPS_MAX_AGE: the default, or the token age when it is longer,
// since a person's API tokens reach the namespace for that long.
func MemberGroupsWindow(tokenGroupsMaxAge time.Duration) time.Duration {
	if tokenGroupsMaxAge > DefaultMemberGroupsWindow {
		return tokenGroupsMaxAge
	}
	return DefaultMemberGroupsWindow
}

// UseTokenGroupsMaxAge widens the member-list window to the API token one when
// that is longer (API_TOKEN_GROUPS_MAX_AGE).
func (s *PostgresGrantStore) UseTokenGroupsMaxAge(maxAge time.Duration) {
	s.memberGroupsWindow = MemberGroupsWindow(maxAge)
}

func (s *PostgresGrantStore) CreateGrant(userID int, namespace, path, permission string, grantedBy *int) (*Grant, error) {
	path, err := CleanGrantPath(path)
	if err != nil {
		return nil, err
	}
	if permission == "" {
		permission = "write"
	}
	if permission != "read" && permission != "write" {
		return nil, fmt.Errorf("permission must be read or write")
	}

	var g Grant
	err = s.db.QueryRow(
		`INSERT INTO access_grants (user_id, namespace, path, permission, granted_by)
		 VALUES ($1, $2, $3, $4, $5)
		 RETURNING id, user_id, namespace, path, permission, granted_by, created_at, label`,
		userID, namespace, path, permission, grantedBy,
	).Scan(&g.ID, &g.UserID, &g.Namespace, &g.Path, &g.Permission, &g.GrantedBy, &g.CreatedAt, &g.Label)
	if err != nil {
		return nil, fmt.Errorf("failed to create grant: %w", err)
	}
	return &g, nil
}

// CreateAskChatGrant is only for a server-created private ask-chat file. A
// pre-existing grant is never upgraded or relabelled by this service path.
func (s *PostgresGrantStore) CreateAskChatGrant(userID int, namespace, path, permission, handle string, grantedBy *int) (*Grant, error) {
	if !strings.HasPrefix(path, "/Chats/ask-") || !strings.HasSuffix(path, ".md") || strings.Contains(strings.TrimPrefix(path, "/Chats/"), "/") || strings.Contains(path, "..") || (permission != "read" && permission != "write") {
		return nil, fmt.Errorf("invalid ask-chat grant")
	}
	label := "ask-chat for " + handle
	g, err := ScanGrant(s.db.QueryRow(`INSERT INTO access_grants(user_id,namespace,path,permission,granted_by,label) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id,namespace,path) DO NOTHING RETURNING id,user_id,namespace,path,permission,granted_by,created_at,label`, userID, namespace, path, permission, grantedBy, label))
	if err != nil {
		return nil, err
	}
	if g == nil {
		return ScanGrant(s.db.QueryRow(`SELECT id,user_id,namespace,path,permission,granted_by,created_at,label FROM access_grants WHERE user_id=$1 AND namespace=$2 AND path=$3`, userID, namespace, path))
	}
	return g, nil
}
func (s *PostgresGrantStore) DeleteAskChatGrants(namespace, prefix string) error {
	prefix = strings.TrimRight(prefix, "/")
	if prefix != "/Chats" && !strings.HasPrefix(prefix, "/Chats/") {
		return nil
	}
	_, err := s.db.Exec(`DELETE FROM access_grants WHERE namespace=$1 AND label LIKE 'ask-chat for %' AND (path=$2 OR starts_with(path,$2||'/'))`, namespace, prefix)
	return err
}

func (s *PostgresGrantStore) UpdateGrantPermission(id int, permission string) error {
	if permission != "read" && permission != "write" {
		return fmt.Errorf("permission must be read or write")
	}
	result, err := s.db.Exec(`UPDATE access_grants SET permission = $1 WHERE id = $2`, permission, id)
	if err != nil {
		return fmt.Errorf("failed to update grant: %w", err)
	}
	rows, _ := result.RowsAffected()
	if rows == 0 {
		return fmt.Errorf("grant not found")
	}
	return nil
}

func (s *PostgresGrantStore) GetGrantsForPath(namespace, path string) ([]GrantWithUser, error) {
	rows, err := s.db.Query(
		`SELECT g.id, g.user_id, g.namespace, g.path, g.permission, g.granted_by, g.created_at, g.label, u.username
		 FROM access_grants g JOIN users u ON g.user_id = u.id
		 WHERE g.namespace = $1 AND g.path = $2
		 ORDER BY u.username`,
		namespace, path,
	)
	if err != nil {
		return nil, fmt.Errorf("failed to query grants for path: %w", err)
	}
	defer rows.Close()

	var grants []GrantWithUser
	for rows.Next() {
		var g GrantWithUser
		if err := rows.Scan(&g.ID, &g.UserID, &g.Namespace, &g.Path, &g.Permission, &g.GrantedBy, &g.CreatedAt, &g.Label, &g.Username); err != nil {
			return nil, fmt.Errorf("failed to scan grant: %w", err)
		}
		grants = append(grants, g)
	}
	return grants, rows.Err()
}

// GetGrant returns a single grant by id, or (nil, nil) if not found.
func (s *PostgresGrantStore) GetGrant(id int) (*Grant, error) {
	row := s.db.QueryRow(
		`SELECT id, user_id, namespace, path, permission, granted_by, created_at, label
		 FROM access_grants WHERE id = $1`, id,
	)
	g, err := ScanGrant(row)
	if err != nil {
		return nil, fmt.Errorf("failed to fetch grant: %w", err)
	}
	return g, nil
}

func (s *PostgresGrantStore) DeleteGrant(id int) error {
	result, err := s.db.Exec(`DELETE FROM access_grants WHERE id = $1`, id)
	if err != nil {
		return fmt.Errorf("failed to delete grant: %w", err)
	}
	rows, _ := result.RowsAffected()
	if rows == 0 {
		return fmt.Errorf("grant not found")
	}
	return nil
}

// DeleteGrantsForNamespace removes every access grant on a namespace, used when
// a workspace/project is decommissioned so no orphaned grants linger. Returns
// the number of grants removed.
func (s *PostgresGrantStore) DeleteGrantsForNamespace(namespace string) (int64, error) {
	result, err := s.db.Exec(`DELETE FROM access_grants WHERE namespace = $1`, namespace)
	if err != nil {
		return 0, fmt.Errorf("failed to delete grants for namespace: %w", err)
	}
	n, _ := result.RowsAffected()
	return n, nil
}

func (s *PostgresGrantStore) GetGrantsForUser(userID int) ([]Grant, error) {
	return s.queryGrants(
		`SELECT id, user_id, namespace, path, permission, granted_by, created_at, label
		 FROM access_grants WHERE user_id = $1 ORDER BY namespace, path`, userID,
	)
}

func (s *PostgresGrantStore) GetGrantsForNamespace(namespace string) ([]Grant, error) {
	return s.queryGrants(
		`SELECT id, user_id, namespace, path, permission, granted_by, created_at, label
		 FROM access_grants WHERE namespace = $1 ORDER BY user_id, path`, namespace,
	)
}

// NamespaceUser is a user who has access to a namespace, for assignment pickers.
type NamespaceUser struct {
	ID       int    `json:"id"`
	Username string `json:"username"`
}

// UsersForNamespace returns the distinct users who have access to the namespace:
// a grant of their own (namespace admins are auto-granted, so they are
// included; superadmins have no grant rows and are not), or membership of an
// access group with a grant on it, as a user member or through an IdP group of
// their last SSO login (user_oidc_groups), while that login is within
// memberGroupsWindow. Blocked accounts are left out: they cannot sign in.
// Ordered by username for a stable picker. It also bounds who can be invited
// to a private chat.
func (s *PostgresGrantStore) UsersForNamespace(namespace string) ([]NamespaceUser, error) {
	rows, err := s.db.Query(
		`SELECT u.id, u.username
		   FROM users u
		  WHERE u.username <> '' AND NOT u.blocked
		    AND (EXISTS (SELECT 1 FROM access_grants g
		                  WHERE g.namespace = $1 AND g.user_id = u.id)
		      OR EXISTS (SELECT 1
		                   FROM access_group_grants gg
		                   JOIN access_group_members m ON m.group_id = gg.group_id
		                  WHERE gg.namespace = $1
		                    AND (m.user_id = u.id
		                         OR m.oidc_group IN (SELECT unnest(o.groups)
		                                               FROM user_oidc_groups o
		                                              WHERE o.user_id = u.id
		                                                AND o.captured_at > now() - make_interval(secs => $2::float8)))))
		  ORDER BY u.username`, namespace, s.memberGroupsWindow.Seconds(),
	)
	if err != nil {
		return nil, fmt.Errorf("users for namespace: %w", err)
	}
	defer rows.Close()
	var users []NamespaceUser
	for rows.Next() {
		var u NamespaceUser
		if err := rows.Scan(&u.ID, &u.Username); err != nil {
			return nil, fmt.Errorf("scan namespace user: %w", err)
		}
		users = append(users, u)
	}
	return users, rows.Err()
}

func (s *PostgresGrantStore) ListAllGrants() ([]GrantWithUser, error) {
	rows, err := s.db.Query(
		`SELECT g.id, g.user_id, g.namespace, g.path, g.permission, g.granted_by, g.created_at, g.label, u.username
		 FROM access_grants g JOIN users u ON g.user_id = u.id
		 ORDER BY u.username, g.namespace, g.path`,
	)
	if err != nil {
		return nil, fmt.Errorf("failed to list all grants: %w", err)
	}
	defer rows.Close()

	var grants []GrantWithUser
	for rows.Next() {
		var g GrantWithUser
		if err := rows.Scan(&g.ID, &g.UserID, &g.Namespace, &g.Path, &g.Permission, &g.GrantedBy, &g.CreatedAt, &g.Label, &g.Username); err != nil {
			return nil, fmt.Errorf("failed to scan grant: %w", err)
		}
		grants = append(grants, g)
	}
	return grants, rows.Err()
}

func (s *PostgresGrantStore) queryGrants(query string, args ...interface{}) ([]Grant, error) {
	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, fmt.Errorf("failed to query grants: %w", err)
	}
	defer rows.Close()

	var grants []Grant
	for rows.Next() {
		var g Grant
		if err := rows.Scan(&g.ID, &g.UserID, &g.Namespace, &g.Path, &g.Permission, &g.GrantedBy, &g.CreatedAt, &g.Label); err != nil {
			return nil, fmt.Errorf("failed to scan grant: %w", err)
		}
		grants = append(grants, g)
	}
	return grants, rows.Err()
}

// CheckAccess returns true if the user has the required permission for the
// given namespace and path.
//
// Access rules:
//   - A grant on "/" covers the entire namespace.
//   - A grant on "/subdir" covers that directory and everything below it.
//   - "write" permission implies "read".
//   - If no matching grant exists, access is denied.
func (s *PostgresGrantStore) CheckAccess(userID int, namespace, path, requiredPermission string) bool {
	grants, err := s.GetGrantsForUser(userID)
	if err != nil {
		return false
	}
	return GrantsAllow(grants, namespace, path, requiredPermission)
}

// GrantsAllow is the one rule for whether a user's grants allow a permission
// on namespace/path: a grant in that namespace whose path covers the requested
// path (PathCovers), where a write grant also satisfies read. CheckAccess uses
// it, and so does the permission layer when it loads a user's grants once to
// filter a whole listing, so the two can never disagree.
func GrantsAllow(grants []Grant, namespace, path, requiredPermission string) bool {
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	for _, g := range grants {
		if g.Namespace != namespace {
			continue
		}
		grantPath := g.Path
		if !strings.HasPrefix(grantPath, "/") {
			grantPath = "/" + grantPath
		}
		if !PathCovers(grantPath, path) {
			continue
		}
		if requiredPermission == "read" {
			// Both "read" and "write" grants satisfy a "read" requirement
			return true
		}
		if requiredPermission == "write" && g.Permission == "write" {
			return true
		}
	}
	return false
}

// GetAccessibleNamespaces returns the list of namespace names the user has
// any grant for.
func (s *PostgresGrantStore) GetAccessibleNamespaces(userID int) ([]string, error) {
	rows, err := s.db.Query(
		`SELECT DISTINCT namespace FROM access_grants WHERE user_id = $1 ORDER BY namespace`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var nsList []string
	for rows.Next() {
		var ns string
		if err := rows.Scan(&ns); err != nil {
			return nil, err
		}
		nsList = append(nsList, ns)
	}
	return nsList, rows.Err()
}

// PathDepth returns the number of non-empty segments in a path:
//
//	"/"            → 0
//	"/foo"         → 1
//	"/foo/bar"     → 2
//	"/foo/bar/baz" → 3
//
// Used by the GRANT_MAX_DEPTH check at grant-creation time. Leading
// and trailing slashes are ignored; "//" collapses are treated as a
// single separator (so accidentally-malformed paths don't game the
// limit).
func PathDepth(p string) int {
	s := strings.Trim(p, "/")
	if s == "" {
		return 0
	}
	depth := 1
	prev := byte(0)
	for i := 0; i < len(s); i++ {
		if s[i] == '/' && prev != '/' {
			depth++
		}
		prev = s[i]
	}
	return depth
}

// PathCovers returns true if grantPath covers requestPath.
// "/" covers everything. "/foo" covers "/foo", "/foo/bar", "/foo/bar/baz".
// requestPath must be canonical: one that still carries a "." or ".." segment
// is never covered, because a prefix match on it says nothing about the path
// a handler will act on once it is cleaned.
func PathCovers(grantPath, requestPath string) bool {
	for _, seg := range strings.Split(requestPath, "/") {
		if seg == "." || seg == ".." {
			return false
		}
	}
	if grantPath == "/" {
		return true
	}
	// Exact match
	if requestPath == grantPath {
		return true
	}
	// requestPath is under grantPath (e.g., grant="/docs", request="/docs/readme.md")
	if strings.HasPrefix(requestPath, grantPath+"/") {
		return true
	}
	return false
}

// ScanGrant scans a single grant from a query row.
func ScanGrant(row *sql.Row) (*Grant, error) {
	var g Grant
	err := row.Scan(&g.ID, &g.UserID, &g.Namespace, &g.Path, &g.Permission, &g.GrantedBy, &g.CreatedAt, &g.Label)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &g, nil
}
