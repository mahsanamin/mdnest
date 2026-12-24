package handlers

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/store"
)

// Keep IdP claims symbolic. An account's last recorded login cannot tell us
// which claims are in every still-valid token. Admin scope is conditional on
// the session role too. A private list intersects, never grants, access.
type decisionACL struct {
	grants []store.Grant
	admins []store.NamespaceAdminWithUser
	groups []decisionGroup
}
type decisionGroup struct {
	grants  []store.GroupGrant
	members []store.GroupMember
}
type decisionAudience struct {
	Users   map[int]bool
	Admins  map[int]bool
	Claims  map[string]bool
	Members []int
}

func (h *ChatHandler) decisionACL(ns string) (*decisionACL, bool) {
	if !h.multiMode {
		return &decisionACL{}, true
	}
	s := h.notesFirst
	if s == nil || s.grants == nil || s.admins == nil || s.groups == nil || h.members == nil {
		return nil, false
	}
	grants, err := s.grants.GetGrantsForNamespace(ns)
	if err != nil {
		return nil, false
	}
	admins, err := s.admins.ListByNamespace(ns)
	if err != nil {
		return nil, false
	}
	groups, err := s.groups.ListGroups()
	if err != nil {
		return nil, false
	}
	acl := &decisionACL{grants: grants, admins: admins}
	for _, g := range groups {
		gg, err := s.groups.ListGrantsForGroup(g.ID)
		if err != nil {
			return nil, false
		}
		gg = slices.DeleteFunc(slices.Clone(gg), func(v store.GroupGrant) bool { return v.Namespace != ns })
		if len(gg) == 0 {
			continue
		}
		members, err := s.groups.ListMembers(g.ID)
		if err != nil {
			return nil, false
		}
		acl.groups = append(acl.groups, decisionGroup{gg, members})
	}
	return acl, true
}

func (h *ChatHandler) readers(acl *decisionACL, ns, p string) (decisionAudience, bool) {
	a := decisionAudience{Users: map[int]bool{}, Admins: map[int]bool{}, Claims: map[string]bool{}}
	if !h.multiMode {
		a.Users[0] = true
		return a, true
	}
	ids, err := h.members.Members(ns, "/"+p)
	if err != nil {
		return a, false
	}
	a.Members = slices.Clone(ids)
	slices.Sort(a.Members)
	for _, g := range acl.grants {
		if a.admits(g.UserID) && store.GrantsAllow([]store.Grant{g}, ns, p, "read") {
			a.Users[g.UserID] = true
		}
	}
	for _, g := range acl.groups {
		if !store.GroupGrantsAllow(g.grants, p, "read") {
			continue
		}
		for _, m := range g.members {
			switch {
			case m.UserID != nil:
				if a.admits(*m.UserID) {
					a.Users[*m.UserID] = true
				}
			case m.OIDCGroup != nil:
				a.Claims[*m.OIDCGroup] = true
			default:
				return a, false
			}
		}
	}
	for _, admin := range acl.admins {
		if a.admits(admin.UserID) && !a.Users[admin.UserID] {
			a.Admins[admin.UserID] = true
		}
	}
	return a, len(a.Users)+len(a.Admins)+len(a.Claims) > 0
}

func (a decisionAudience) admits(id int) bool {
	return len(a.Members) == 0 || slices.Contains(a.Members, id)
}
func (a decisionAudience) subsetOf(b decisionAudience) bool {
	for id := range a.Users {
		if !b.Users[id] {
			return false
		}
	}
	for id := range a.Admins {
		if !b.Users[id] && !b.Admins[id] {
			return false
		}
	}
	for claim := range a.Claims {
		if len(a.Members) == 0 {
			if !b.Claims[claim] || len(b.Members) > 0 {
				return false
			}
		} else {
			for _, id := range a.Members {
				if !b.Users[id] && !(b.admits(id) && b.Claims[claim]) {
					return false
				}
			}
		}
	}
	return true
}
func (a decisionAudience) label() string {
	if a.Users[0] {
		return "Single-user workspace"
	}
	if len(a.Members) > 0 {
		return fmt.Sprintf("Invite only (%d on the member list)", len(a.Members))
	}
	if len(a.Claims) > 0 {
		return "Workspace readers with access, including sign-in groups"
	}
	return fmt.Sprintf("Up to %d workspace readers", len(a.Users)+len(a.Admins))
}

// Require exact on-disk spelling even on case-insensitive volumes. An alias
// could otherwise bypass both a path grant and the per-note lock.
func (h *ChatHandler) decisionPath(ns, p string, missingOK bool) bool {
	clean, ok := SafeRelPath(p)
	if !ok || clean != p || !ValidNamespaceName(ns) || h.notesFirst == nil || h.store.Kind() != "local" || strings.ContainsAny(p, "\\[]|") || strings.IndexFunc(ns+p, unicode.IsControl) >= 0 {
		return false
	}
	base := filepath.Join(h.notesFirst.root, ns)
	if SafePath(base, p) == "" {
		return false
	}
	dir := h.notesFirst.root
	parts := strings.Split(ns+"/"+p, "/")
	for i, part := range parts {
		entries, err := os.ReadDir(dir)
		if err != nil {
			return false
		}
		found := false
		for _, entry := range entries {
			if entry.Name() != part {
				continue
			}
			found = true
			if entry.Type()&os.ModeSymlink != 0 {
				return false
			}
			if i == len(parts)-1 {
				return entry.Type().IsRegular()
			}
			if !entry.IsDir() {
				return false
			}
			break
		}
		dir = filepath.Join(dir, part)
		if !found {
			_, err := os.Lstat(dir)
			return missingOK && i == len(parts)-1 && os.IsNotExist(err)
		}
	}
	return false
}

func (h *ChatHandler) decisionAccess(r *http.Request, ns, p string, write bool) bool {
	if h.canRead == nil || !h.canRead(r, ns, p) {
		return false
	}
	if !h.multiMode {
		return true
	}
	pc := middleware.CheckerFrom(r.Context())
	u := middleware.UserFromContext(r.Context())
	return u != nil && u.ID > 0 && pc != nil && (!write || pc.CheckWrite(r, ns, p))
}

func (h *ChatHandler) notesAudience(r *http.Request, ns, room, source string) (string, bool) {
	if !h.decisionPath(ns, room, false) || !h.decisionPath(ns, source, false) || !h.decisionAccess(r, ns, room, false) || !h.decisionAccess(r, ns, source, false) {
		return "", false
	}
	acl, ok := h.decisionACL(ns)
	if !ok {
		return "", false
	}
	a, ok := h.readers(acl, ns, room)
	if !ok {
		return "", false
	}
	b, ok := h.readers(acl, ns, source)
	return a.label(), ok && a.subsetOf(b)
}
