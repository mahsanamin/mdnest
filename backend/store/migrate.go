package store

import (
	"fmt"
	"log"
	"strings"
)

// migrations is an ordered list of SQL statements.
// Each entry runs once. We track applied migrations by sequence number
// in a simple migrations table.
var migrations = []struct {
	name string
	sql  string
}{
	{
		name: "001_create_users",
		sql: `
			CREATE TABLE IF NOT EXISTS users (
				id            SERIAL PRIMARY KEY,
				email         TEXT UNIQUE NOT NULL,
				username      TEXT UNIQUE NOT NULL,
				password_hash TEXT NOT NULL,
				role          TEXT NOT NULL DEFAULT 'collaborator',
				invited_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
				created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
			);
		`,
	},
	{
		name: "002_create_access_grants",
		sql: `
			CREATE TABLE IF NOT EXISTS access_grants (
				id          SERIAL PRIMARY KEY,
				user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				namespace   TEXT NOT NULL,
				path        TEXT NOT NULL DEFAULT '/',
				permission  TEXT NOT NULL DEFAULT 'write',
				granted_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
				created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
				UNIQUE(user_id, namespace, path)
			);
			CREATE INDEX IF NOT EXISTS idx_access_grants_user_id ON access_grants(user_id);
			CREATE INDEX IF NOT EXISTS idx_access_grants_namespace ON access_grants(namespace);
		`,
	},
	{
		name: "003_add_2fa_and_password_fields",
		sql: `
			ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;
			ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret TEXT;
			ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT false;
			ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_codes TEXT;
		`,
	},
	{
		name: "004_add_blocked",
		sql: `
			ALTER TABLE users ADD COLUMN IF NOT EXISTS blocked BOOLEAN NOT NULL DEFAULT false;
		`,
	},
	{
		// Federated identity: Firebase Auth becomes the identity source, but
		// authorization (role, grants, blocked) stays per-server in Postgres.
		// Additive-only — safe on local-mode deployments that never enable
		// Firebase. Existing rows keep their username/password_hash values;
		// we just drop the NOT NULL so Firebase-claimed rows don't require them.
		name: "005_add_firebase_uid",
		sql: `
			ALTER TABLE users ADD COLUMN IF NOT EXISTS firebase_uid TEXT UNIQUE;
			ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
			ALTER TABLE users ALTER COLUMN username DROP NOT NULL;
			CREATE INDEX IF NOT EXISTS idx_users_firebase_uid ON users(firebase_uid);
			CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
		`,
	},
	{
		// Profile metadata from federated identity providers (SSO `picture` and
		// `name` claims, Firebase displayName / photoURL). Used by the frontend
		// to render the user's actual face + name in the sidebar instead of
		// the "?" placeholder. Plain TEXT, no constraints — IdP URLs are
		// arbitrary HTTPS, names can be any unicode.
		name: "006_add_avatar_url",
		sql: `
			ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;
		`,
	},
	{
		// Three-tier role hierarchy: superadmin (global) / admin (per
		// namespace via namespace_admins) / collaborator (grants only).
		// Existing global admins are renamed to superadmin so they keep
		// the all-namespaces bypass. New admins post-upgrade are
		// namespace-scoped — their administrative powers depend on rows
		// in namespace_admins, and they get an implicit write grant on
		// the namespaces they admin (created by the promote handler).
		name: "007_namespace_admins",
		sql: `
			UPDATE users SET role = 'superadmin' WHERE role = 'admin';

			CREATE TABLE IF NOT EXISTS namespace_admins (
				user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				namespace  TEXT NOT NULL,
				granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
				created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
				PRIMARY KEY (user_id, namespace)
			);
			CREATE INDEX IF NOT EXISTS idx_namespace_admins_namespace ON namespace_admins(namespace);
		`,
	},
	{
		// API/MCP tokens move from the tokens.json file into Postgres in
		// multi mode, so a multi-replica deployment shares them through the
		// database instead of a ReadWriteMany secrets volume. Single mode is
		// unaffected — it keeps the file backend. user_id is the owner (NULL
		// for legacy/single-mode-style tokens); username/role are resolved by
		// joining users at read time.
		name: "008_api_tokens",
		sql: `
			CREATE TABLE IF NOT EXISTS api_tokens (
				id           TEXT PRIMARY KEY,
				name         TEXT NOT NULL,
				token_hash   TEXT UNIQUE NOT NULL,
				token_suffix TEXT NOT NULL,
				user_id      INTEGER REFERENCES users(id) ON DELETE CASCADE,
				created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
			);
			CREATE INDEX IF NOT EXISTS idx_api_tokens_user_id ON api_tokens(user_id);
		`,
	},
	{
		// Per-workspace git remote config (multi mode, opt-in). A row overrides
		// the coarse env-based mirror default (GIT_REMOTE_URL) for one
		// namespace: notes in that workspace mirror to a specific repository
		// over HTTPS (PAT) or SSH (deploy key), instead of the group default.
		//
		// owner_id NULL  = a shared/team workspace configured by an admin.
		// is_personal    = a user's personal workspace (owner_id = that user),
		//                  excluded from the grants model (the owner has
		//                  implicit access; it is never listed in admin grant
		//                  UIs). The partial unique index caps it at one per
		//                  user. credential_encrypted holds the PAT or SSH
		//                  private key sealed with AES-256-GCM (see
		//                  backend/secrets); known_hosts is public host-key
		//                  material for SSH StrictHostKeyChecking and stays
		//                  plaintext.
		name: "009_create_workspaces",
		sql: `
			CREATE TABLE IF NOT EXISTS workspaces (
				id                   SERIAL PRIMARY KEY,
				namespace            TEXT NOT NULL UNIQUE,
				owner_id             INTEGER REFERENCES users(id) ON DELETE CASCADE,
				is_personal          BOOLEAN NOT NULL DEFAULT false,
				git_enabled          BOOLEAN NOT NULL DEFAULT false,
				transport            TEXT NOT NULL DEFAULT 'https',
				remote_url           TEXT NOT NULL DEFAULT '',
				username             TEXT NOT NULL DEFAULT 'oauth2',
				branch               TEXT NOT NULL DEFAULT 'main',
				known_hosts          TEXT NOT NULL DEFAULT '',
				credential_encrypted TEXT NOT NULL DEFAULT '',
				created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
				updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
			);
			CREATE INDEX IF NOT EXISTS idx_workspaces_owner_id ON workspaces(owner_id);
			CREATE UNIQUE INDEX IF NOT EXISTS idx_workspaces_personal_owner
				ON workspaces(owner_id) WHERE is_personal;
		`,
	},
	{
		// Workspace groups: a shared git remote base (the DB/UI equivalent of the
		// GIT_REMOTE_URL env provisioning). Workspaces created in a group inherit
		// its transport/base/credential and mirror to <base_url>/<namespace>.git,
		// so an operator declares the base + token once and adds namespaces to it.
		// workspaces.group_id links a namespace to its group; ON DELETE CASCADE so
		// removing a group removes its members' mirror config (never the notes).
		name: "010_create_workspace_groups",
		sql: `
			CREATE TABLE IF NOT EXISTS workspace_groups (
				id                   SERIAL PRIMARY KEY,
				name                 TEXT NOT NULL UNIQUE,
				transport            TEXT NOT NULL DEFAULT 'https',
				base_url             TEXT NOT NULL,
				username             TEXT NOT NULL DEFAULT 'oauth2',
				branch               TEXT NOT NULL DEFAULT 'main',
				known_hosts          TEXT NOT NULL DEFAULT '',
				credential_encrypted TEXT NOT NULL DEFAULT '',
				created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
				updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
			);
			ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS group_id INTEGER
				REFERENCES workspace_groups(id) ON DELETE CASCADE;
			CREATE INDEX IF NOT EXISTS idx_workspaces_group_id ON workspaces(group_id);
		`,
	},
	{
		// Per-namespace mirror sync status: the durability writer records the
		// outcome of the last two-way sync on the workspace row so the owner sees
		// why mirroring is failing (bad token, missing branch, unreachable remote)
		// instead of a silently-empty namespace. last_sync_error is '' on success.
		name: "011_workspace_sync_status",
		sql: `
			ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS last_sync_error TEXT NOT NULL DEFAULT '';
			ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS last_sync_at TIMESTAMPTZ;
		`,
	},
	{
		// A group's provenance. 'ui' groups are created and fully managed by a
		// superadmin from the admin panel. 'provisioned' groups are reconciled on
		// boot from operator config (GIT_REMOTE_URL + token): the admin panel may
		// only manage their sub-projects (add/remove namespaces), never edit or
		// delete the group itself, since it is owned by the deployment.
		name: "012_workspace_group_source",
		sql: `
			ALTER TABLE workspace_groups ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'ui';
		`,
	},
	{
		// Role-based access ("Groups"): named, superadmin-managed sets whose
		// members are either mdnest users or IdP (OIDC) group IDs, and which
		// carry namespace grants that mirror access_grants. Access becomes the
		// union of a user's own grants and the grants of every group they
		// belong to. Fully additive: with no rows, behaviour is unchanged.
		name: "013_create_access_groups",
		sql: `
			CREATE TABLE IF NOT EXISTS access_groups (
				id          SERIAL PRIMARY KEY,
				name        TEXT UNIQUE NOT NULL,
				description TEXT NOT NULL DEFAULT '',
				created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
			);
			CREATE TABLE IF NOT EXISTS access_group_members (
				group_id   INTEGER NOT NULL REFERENCES access_groups(id) ON DELETE CASCADE,
				user_id    INTEGER REFERENCES users(id) ON DELETE CASCADE,
				oidc_group TEXT,
				-- optional human label for an OIDC group id (display only; the
				-- code matches on oidc_group, never on this)
				oidc_group_label TEXT NOT NULL DEFAULT '',
				created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
				-- exactly one of user_id / oidc_group is set
				CHECK ((user_id IS NULL) <> (oidc_group IS NULL))
			);
			CREATE UNIQUE INDEX IF NOT EXISTS idx_access_group_members_user
				ON access_group_members(group_id, user_id) WHERE user_id IS NOT NULL;
			CREATE UNIQUE INDEX IF NOT EXISTS idx_access_group_members_oidc
				ON access_group_members(group_id, oidc_group) WHERE oidc_group IS NOT NULL;
			CREATE INDEX IF NOT EXISTS idx_access_group_members_uid ON access_group_members(user_id);
			CREATE INDEX IF NOT EXISTS idx_access_group_members_gid ON access_group_members(group_id);
			CREATE TABLE IF NOT EXISTS access_group_grants (
				id          SERIAL PRIMARY KEY,
				group_id    INTEGER NOT NULL REFERENCES access_groups(id) ON DELETE CASCADE,
				namespace   TEXT NOT NULL,
				path        TEXT NOT NULL DEFAULT '/',
				permission  TEXT NOT NULL DEFAULT 'write',
				granted_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
				created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
				UNIQUE(group_id, namespace, path)
			);
			CREATE INDEX IF NOT EXISTS idx_access_group_grants_group ON access_group_grants(group_id);
			CREATE INDEX IF NOT EXISTS idx_access_group_grants_ns ON access_group_grants(namespace);
		`,
	},
	{
		// Per-note authorship trail. Every save appends a row here, so mdnest
		// can answer "who created / last edited / contributed to this note"
		// without leaning on git blame — which is lossy because commits are
		// made by a bot identity and a single debounced commit can aggregate
		// several files edited by several people. user_id is SET NULL (not
		// CASCADE) on user deletion so the history survives the account.
		name: "014_create_note_activity",
		sql: `
			CREATE TABLE IF NOT EXISTS note_activity (
				id         BIGSERIAL PRIMARY KEY,
				namespace  TEXT NOT NULL,
				path       TEXT NOT NULL,
				note_id    TEXT,
				user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
				action     TEXT NOT NULL,
				created_at TIMESTAMPTZ NOT NULL DEFAULT now()
			);
			CREATE INDEX IF NOT EXISTS idx_note_activity_ns_path ON note_activity(namespace, path);
			CREATE INDEX IF NOT EXISTS idx_note_activity_user ON note_activity(user_id);
		`,
	},
	{
		// Per-user UI preferences (currently just the theme). Deliberately a
		// key/value table rather than a column per setting: these are opaque
		// client-owned strings, so a new one must not need a migration. The
		// server still enforces a key allowlist and a length cap in
		// store.ValidPreference — the schema is open, the endpoint is not.
		// CASCADE on user deletion: a preference has no meaning without its
		// user, unlike note_activity which is deliberately kept.
		name: "015_create_user_preferences",
		sql: `
			CREATE TABLE IF NOT EXISTS user_preferences (
				user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				key        TEXT NOT NULL,
				value      TEXT NOT NULL,
				updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
				PRIMARY KEY (user_id, key)
			);
		`,
	},
	{
		// One row per user holding the WHOLE board as a JSON document, not one
		// row per card. The API replaces the board on every change (the client
		// owns ordering and card identity), so a row-per-card schema would add
		// a diff step and a partial-write failure mode to buy queryability
		// nothing asks for. The shape is validated in store.ValidateBoard
		// before it ever reaches this column.
		// CASCADE on user deletion: a personal scratch board has no meaning
		// without its user, same as user_preferences.
		name: "016_create_user_stickies",
		sql: `
			CREATE TABLE IF NOT EXISTS user_stickies (
				user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
				data       TEXT NOT NULL,
				updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
			);
		`,
	},
	{
		// Private chats (issue #127). A chat with rows here is readable and
		// writable only by the users listed; a chat with none is open, as
		// before. Keyed by namespace + canonical note path, the form the
		// permission checker matches, and moved along with the note by the
		// routes that move, copy and delete. user_id deliberately has NO
		// foreign key: with ON DELETE CASCADE, deleting the account of a
		// chat's only member would leave it with no rows, and no rows means
		// open, so the chat would silently become readable by everyone. A
		// deleted user's row keeps the chat private, and ids are never
		// reused (SERIAL), so it grants nothing. added_by is SET NULL so the
		// record of an invite outlives the person who sent it.
		name: "017_create_chat_members",
		sql: `
			CREATE TABLE IF NOT EXISTS chat_members (
				namespace  TEXT NOT NULL,
				path       TEXT NOT NULL,
				user_id    INTEGER NOT NULL,
				added_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
				added_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
				PRIMARY KEY (namespace, path, user_id)
			);
		`,
	},
	{
		// Keys are compared lowercased (a case-insensitive mount serves
		// CHATS/SECRET.md as Chats/secret.md). 017 shipped on develop
		// storing them as spelled, so lower them here: a row left in its
		// original case would no longer be found, and its chat would be
		// silently OPEN. Copies first, then the old rows, so no moment has
		// neither. ASCII keys only: Postgres lower() and Go's
		// strings.ToLower (what the checker uses) agree on ASCII but not on
		// every other letter. lowerChatMemberKeys lowers the rest in Go.
		name: "018_chat_members_lowercase_paths",
		sql: `
			INSERT INTO chat_members (namespace, path, user_id, added_by, added_at)
				SELECT namespace, lower(path), user_id, added_by, added_at
				FROM chat_members WHERE path <> lower(path) AND path ~ '^[ -~]*$'
				ON CONFLICT (namespace, path, user_id) DO NOTHING;
			DELETE FROM chat_members WHERE path <> lower(path) AND path ~ '^[ -~]*$';
		`,
	},
	{
		// The IdP groups of each user's last SSO login, for their API tokens
		// (API_TOKEN_GROUPS_MAX_AGE). One row per user, replaced at each login.
		name: "019_create_user_oidc_groups",
		sql: `
			CREATE TABLE IF NOT EXISTS user_oidc_groups (
				user_id     INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
				groups      TEXT[] NOT NULL,
				captured_at TIMESTAMPTZ NOT NULL DEFAULT now()
			);
		`,
	},
	{
		// MCP OAuth refresh sessions (SSO_REFRESH_MAX_AGE): the hash of the
		// mdnest refresh token and the IdP's refresh token, encrypted.
		name: "020_create_sso_refresh_sessions",
		sql: `
			CREATE TABLE IF NOT EXISTS sso_refresh_sessions (
				id                  TEXT PRIMARY KEY,
				user_id             INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				token_hash          TEXT NOT NULL UNIQUE,
				previous_token_hash TEXT,
				idp_refresh_token   BYTEA NOT NULL,
				created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
				last_used_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
				expires_at          TIMESTAMPTZ NOT NULL
			);
			CREATE INDEX IF NOT EXISTS sso_refresh_sessions_previous ON sso_refresh_sessions (previous_token_hash);
		`,
	},
	{
		name: "021_access_grant_labels",
		sql:  `ALTER TABLE access_grants ADD COLUMN IF NOT EXISTS label TEXT NOT NULL DEFAULT '';`,
	},
	{
		// One hue per name per workspace, handed out by the server so every
		// device shows the same chat colors (store/chat_colors.go). Names are
		// chat labels (accounts and agents), so there is no user foreign key.
		name: "022_create_chat_colors",
		sql: `
			CREATE TABLE IF NOT EXISTS chat_colors (
				namespace  TEXT NOT NULL,
				name       TEXT NOT NULL,
				hue        INTEGER NOT NULL CHECK (hue >= 0 AND hue < 360),
				updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
				PRIMARY KEY (namespace, name)
			);
		`,
	},
	{
		// Feature switches saved from the Features screen
		// (store/feature_settings.go). No row means the config file decides.
		name: "023_create_feature_settings",
		sql: `
			CREATE TABLE IF NOT EXISTS feature_settings (
				key        TEXT PRIMARY KEY,
				is_on      BOOLEAN NOT NULL,
				updated_by TEXT NOT NULL DEFAULT '',
				updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
			);
		`,
	},
}

// Migrate runs all pending migrations. Safe to call on every startup.
func (db *DB) Migrate() error {
	// Create migrations tracking table
	_, err := db.Exec(`
		CREATE TABLE IF NOT EXISTS schema_migrations (
			id         SERIAL PRIMARY KEY,
			name       TEXT UNIQUE NOT NULL,
			applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
		);
	`)
	if err != nil {
		return fmt.Errorf("failed to create migrations table: %w", err)
	}

	for _, m := range migrations {
		// Check if already applied
		var exists bool
		err := db.QueryRow("SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE name = $1)", m.name).Scan(&exists)
		if err != nil {
			return fmt.Errorf("failed to check migration %s: %w", m.name, err)
		}
		if exists {
			continue
		}

		// Apply migration
		log.Printf("applying migration: %s", m.name)
		if _, err := db.Exec(m.sql); err != nil {
			return fmt.Errorf("migration %s failed: %w", m.name, err)
		}

		// Record it
		if _, err := db.Exec("INSERT INTO schema_migrations (name) VALUES ($1)", m.name); err != nil {
			return fmt.Errorf("failed to record migration %s: %w", m.name, err)
		}

		log.Printf("migration applied: %s", m.name)
	}

	if err := db.lowerChatMemberKeys(); err != nil {
		return fmt.Errorf("lowercase chat member keys: %w", err)
	}

	if _, err := db.trimAccessPaths(); err != nil {
		return fmt.Errorf("access paths that end in a slash: %w", err)
	}

	log.Println("database schema is up to date")
	return nil
}

// lowerChatMemberKeys lowers any chat_members key that is not already in the
// form the permission checker looks up (strings.ToLower). Migration 018 does
// ASCII keys in SQL; this covers the rest with Go's own rules, because
// Postgres lower() can disagree with them on non-ASCII letters, and a key the
// checker never finds leaves its chat open. Runs on every start; with no such
// rows it is one cheap query.
func (db *DB) lowerChatMemberKeys() error {
	rows, err := db.Query(`SELECT DISTINCT namespace, path FROM chat_members WHERE path ~ '[^ -~]' OR path <> lower(path)`)
	if err != nil {
		return err
	}
	type key struct{ ns, path string }
	var todo []key
	for rows.Next() {
		var k key
		if err := rows.Scan(&k.ns, &k.path); err != nil {
			rows.Close()
			return err
		}
		if strings.ToLower(k.path) != k.path {
			todo = append(todo, k)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, k := range todo {
		tx, err := db.Begin()
		if err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO chat_members (namespace, path, user_id, added_by, added_at)
			SELECT namespace, $3, user_id, added_by, added_at FROM chat_members
			WHERE namespace = $1 AND path = $2
			ON CONFLICT (namespace, path, user_id) DO NOTHING`, k.ns, k.path, strings.ToLower(k.path)); err != nil {
			tx.Rollback()
			return err
		}
		if _, err := tx.Exec(`DELETE FROM chat_members WHERE namespace = $1 AND path = $2`, k.ns, k.path); err != nil {
			tx.Rollback()
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	if len(todo) > 0 {
		log.Printf("chat members: lowered %d key(s)", len(todo))
	}
	return nil
}

// trimAccessPaths corrects access rows stored with a slash at the end
// ("/Garden/"), from before CleanGrantPath: they matched nothing, so the
// person or group never got the folder (T-183). It returns how many rows it
// changed or removed.
//
// When the same owner also has a row that works for that path, that row is the
// access in force: it stays as it is and the dead one goes, so nobody ends up
// with more than an admin can see working today. Of several dead rows for one
// path the one with the least access stays. A row of only slashes is left
// alone: it would open the whole namespace.
//
// Runs on every start, so a row written by an older server during a rolling
// upgrade is corrected too. Both tables change in one transaction, and with no
// such rows it is one cheap query.
func (db *DB) trimAccessPaths() (int64, error) {
	const dead = `path ~ '[^/]/+$'`
	var any bool
	if err := db.QueryRow(`SELECT EXISTS(SELECT 1 FROM access_grants WHERE ` + dead + `)
		OR EXISTS(SELECT 1 FROM access_group_grants WHERE ` + dead + `)`).Scan(&any); err != nil || !any {
		return 0, err
	}
	tx, err := db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	// Nobody may add a row between the two statements below.
	if _, err := tx.Exec(`LOCK TABLE access_grants, access_group_grants IN SHARE ROW EXCLUSIVE MODE`); err != nil {
		return 0, err
	}
	var total int64
	for _, tbl := range accessTables {
		removed, err := tx.Exec(fmt.Sprintf(`DELETE FROM %[1]s d USING %[1]s k
			WHERE d.%[3]s AND k.id <> d.id AND k.%[2]s = d.%[2]s AND k.namespace = d.namespace
			  AND k.path ~ '[^/]' AND btrim(k.path, '/') = btrim(d.path, '/')
			  AND (k.path !~ '/$' OR (k.permission, k.id) < (d.permission, d.id))`, tbl.name, tbl.owner, dead))
		if err != nil {
			return 0, fmt.Errorf("%s: %w", tbl.name, err)
		}
		changed, err := tx.Exec(fmt.Sprintf(`UPDATE %s SET path = '/' || btrim(path, '/') WHERE %s`, tbl.name, dead))
		if err != nil {
			return 0, fmt.Errorf("%s: %w", tbl.name, err)
		}
		r, _ := removed.RowsAffected()
		c, _ := changed.RowsAffected()
		total += r + c
		log.Printf("%s: corrected %d path(s) that ended in a slash, removed %d that repeated another row", tbl.name, c, r)
	}
	return total, tx.Commit()
}
