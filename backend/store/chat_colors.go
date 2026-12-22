package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"unicode/utf8"
)

// Chat colors: one hue (0..359) per name in a workspace, handed out by the
// server so every browser and device shows the same color for the same name.
// A browser used to pick colors itself, in the order it met the names, so two
// browsers that met clashing names in a different order disagreed.
//
// This is display state, not note content: it lives beside the preferences,
// never in the notes folder.

// ErrChatColorTaken is returned when another name in the same chat already has
// the requested hue.
var ErrChatColorTaken = errors.New("that color is already used in this chat")

// ChatColorStore hands out and stores name colors per workspace.
type ChatColorStore interface {
	// Ensure returns the hue of every given name, assigning one to each name
	// that has none yet.
	Ensure(ns string, names []string) (map[string]int, error)
	// Set changes one name's hue. peers are the names of the chat it was
	// changed in: ErrChatColorTaken when one of them has that hue. Names
	// elsewhere in the workspace are not compared, so a color held in a chat
	// the caller cannot read is never confirmed, and a workspace with more
	// names than hues can still pick.
	Set(ns, name string, hue int, peers []string) error
}

// chatColorGap is how far apart, in degrees, a new name's color must be from
// every color in use before its preferred hue is accepted as it is.
const chatColorGap = 24

// PickChatHue chooses a hue for name given the hues already in use. The name
// decides the preferred hue; when that sits too close to one in use, the
// middle of the widest free arc is taken instead.
func PickChatHue(name string, taken []int) int {
	var h uint32
	for _, ch := range name {
		h = h*31 + uint32(ch)
	}
	hue := int(math.Mod(float64(h)*137.508, 360))
	if len(taken) == 0 {
		return hue
	}
	ordered := append([]int(nil), taken...)
	sort.Ints(ordered)
	clear := true
	for _, other := range ordered {
		d := hue - other
		if d < 0 {
			d = -d
		}
		if d > 180 {
			d = 360 - d
		}
		if d < chatColorGap {
			clear = false
			break
		}
	}
	if !clear {
		best := -1
		for i, angle := range ordered {
			next := ordered[0] + 360
			if i+1 < len(ordered) {
				next = ordered[i+1]
			}
			if gap := next - angle; gap > best {
				best = gap
				hue = (angle + gap/2) % 360
			}
		}
	}
	// With every arc used up the midpoint can land on a taken hue. Step to
	// the next free one; past 360 names a repeat cannot be avoided.
	used := make(map[int]bool, len(ordered))
	for _, t := range ordered {
		used[t] = true
	}
	for i := 0; i < 360 && used[hue]; i++ {
		hue = (hue + 1) % 360
	}
	return hue
}

// A chat's authors come from note text, which anyone with write access can
// fill with made-up names. These limits keep one such note from growing the
// store without end or holding the workspace lock for long. A name past the
// per-read limit gets no shared color on that read, and the browser picks one
// for it. A full workspace makes room by dropping names nobody asked for in
// that request, so made-up names can never keep a real one out for good.
const (
	maxChatColorNames   = 1000 // stored names per workspace
	maxChatColorsPerAsk = 100  // new names one read may add
	maxChatColorNameLen = 60   // characters, the same limit as a chat label
)

// storableChatColorName: names come from note text, so one can hold bytes
// Postgres refuses (a NUL, invalid UTF-8) or be longer than any chat label.
// Such a name gets no shared color and must not fail the names beside it.
func storableChatColorName(name string) bool {
	return name != "" && utf8.ValidString(name) && !strings.ContainsRune(name, 0) &&
		utf8.RuneCountInString(name) <= maxChatColorNameLen
}

// knownChatHues returns the stored hue of each given name. complete is true
// when no storable name is missing, so nothing has to be written.
func knownChatHues(have map[string]int, names []string) (out map[string]int, complete bool) {
	out = map[string]int{}
	complete = true
	for _, name := range names {
		if hue, ok := have[name]; ok {
			out[name] = hue
		} else if storableChatColorName(name) {
			complete = false
		}
	}
	return out, complete
}

// chatColorToDrop picks a stored name to give up so another fits, never one
// in keep. Go walks a map in random order, which is the point: no choice of
// made-up names can aim the loss at the real ones. "" when every stored name
// is in keep.
func chatColorToDrop(have map[string]int, keep, gone map[string]bool) string {
	for name := range have {
		if !keep[name] && !gone[name] {
			return name
		}
	}
	return ""
}

// assignChatHues fills in a hue for each missing name, in sorted order so the
// result does not depend on the order the names were asked for. dropped lists
// stored names to delete so the workspace stays within its limit.
func assignChatHues(have map[string]int, names []string) (out, added map[string]int, dropped []string) {
	out = map[string]int{}
	added = map[string]int{}
	taken := make([]int, 0, len(have))
	for _, hue := range have {
		taken = append(taken, hue)
	}
	missing := []string{}
	seen := map[string]bool{}
	for _, name := range names {
		if seen[name] || !storableChatColorName(name) {
			continue
		}
		seen[name] = true
		if hue, ok := have[name]; ok {
			out[name] = hue
		} else {
			missing = append(missing, name)
		}
	}
	sort.Strings(missing)
	gone := map[string]bool{}
	for _, name := range missing {
		if len(added) >= maxChatColorsPerAsk {
			break
		}
		if len(have)+len(added)-len(dropped) >= maxChatColorNames {
			old := chatColorToDrop(have, seen, gone)
			if old == "" {
				break
			}
			gone[old] = true
			dropped = append(dropped, old)
		}
		hue := PickChatHue(name, taken)
		taken = append(taken, hue)
		out[name] = hue
		added[name] = hue
	}
	return out, added, dropped
}

// ErrChatColorsFull means the chat alone holds as many names as a workspace
// may store, so there is nothing to drop for one more.
var ErrChatColorsFull = errors.New("this chat has too many names for another color")

// chatColorSetPlan checks a color change and says which stored name, if any,
// has to go to make room for it.
func chatColorSetPlan(have map[string]int, name string, hue int, peers []string) (drop string, err error) {
	if !storableChatColorName(name) {
		return "", ErrChatColorsFull
	}
	keep := map[string]bool{name: true}
	for _, peer := range peers {
		keep[peer] = true
		if h, ok := have[peer]; ok && peer != name && h == hue {
			return "", ErrChatColorTaken
		}
	}
	if _, stored := have[name]; stored || len(have) < maxChatColorNames {
		return "", nil
	}
	if drop = chatColorToDrop(have, keep, nil); drop == "" {
		return "", ErrChatColorsFull
	}
	return drop, nil
}

// --- Postgres ---------------------------------------------------------------

// PostgresChatColorStore stores colors in the chat_colors table.
type PostgresChatColorStore struct {
	db *DB
}

// NewPostgresChatColorStore creates a Postgres-backed color store.
func NewPostgresChatColorStore(db *DB) *PostgresChatColorStore {
	return &PostgresChatColorStore{db: db}
}

// chatColorRows is the part of *sql.DB and *sql.Tx the color read needs.
type chatColorRows interface {
	Query(query string, args ...any) (*sql.Rows, error)
}

func readChatColors(q chatColorRows, ns string) (map[string]int, error) {
	rows, err := q.Query(`SELECT name, hue FROM chat_colors WHERE namespace = $1`, ns)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	have := map[string]int{}
	for rows.Next() {
		var name string
		var hue int
		if err := rows.Scan(&name, &hue); err != nil {
			return nil, err
		}
		have[name] = hue
	}
	return have, rows.Err()
}

// chatColorWrite is what a change may do inside the workspace lock.
type chatColorWrite struct {
	put  func(name string, hue int) error
	drop func(name string) error
}

// locked runs fn with the workspace's colors read under a transaction-scoped
// advisory lock, so two servers handing out or changing colors for the same
// workspace at the same moment take turns instead of both winning.
func (s *PostgresChatColorStore) locked(ns string, fn func(have map[string]int, w chatColorWrite) error) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`SELECT pg_advisory_xact_lock(hashtext('chat_colors:' || $1))`, ns); err != nil {
		return err
	}
	have, err := readChatColors(tx, ns)
	if err != nil {
		return err
	}
	w := chatColorWrite{
		put: func(name string, hue int) error {
			_, err := tx.Exec(`
				INSERT INTO chat_colors (namespace, name, hue, updated_at) VALUES ($1, $2, $3, NOW())
				ON CONFLICT (namespace, name) DO UPDATE SET hue = EXCLUDED.hue, updated_at = NOW()`, ns, name, hue)
			return err
		},
		drop: func(name string) error {
			_, err := tx.Exec(`DELETE FROM chat_colors WHERE namespace = $1 AND name = $2`, ns, name)
			return err
		},
	}
	if err := fn(have, w); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *PostgresChatColorStore) Ensure(ns string, names []string) (map[string]int, error) {
	// Nearly every read finds every name stored. That case is one plain
	// SELECT: no transaction, and no workspace lock to queue behind.
	have, err := readChatColors(s.db, ns)
	if err != nil {
		return nil, err
	}
	if out, complete := knownChatHues(have, names); complete {
		return out, nil
	}
	var out map[string]int
	err = s.locked(ns, func(have map[string]int, w chatColorWrite) error {
		var added map[string]int
		var dropped []string
		out, added, dropped = assignChatHues(have, names)
		for _, name := range dropped {
			if err := w.drop(name); err != nil {
				return err
			}
		}
		for name, hue := range added {
			if err := w.put(name, hue); err != nil {
				return err
			}
		}
		return nil
	})
	return out, err
}

func (s *PostgresChatColorStore) Set(ns, name string, hue int, peers []string) error {
	return s.locked(ns, func(have map[string]int, w chatColorWrite) error {
		drop, err := chatColorSetPlan(have, name, hue, peers)
		if err != nil {
			return err
		}
		if drop != "" {
			if err := w.drop(drop); err != nil {
				return err
			}
		}
		return w.put(name, hue)
	})
}

// --- File (single mode) ------------------------------------------------------

// FileChatColorStore stores colors in chat-colors.json under the secrets
// directory, the declared volume that already holds preferences.json.
type FileChatColorStore struct {
	dir string
	mu  sync.Mutex
	ns  map[string]map[string]int
}

// NewFileChatColorStore creates a file-backed color store rooted at dir.
func NewFileChatColorStore(dir string) *FileChatColorStore {
	s := &FileChatColorStore{dir: dir, ns: map[string]map[string]int{}}
	data, err := os.ReadFile(s.path())
	if err != nil {
		return s
	}
	// A corrupt file yields an empty store: colors are a convenience and must
	// never stop the server from starting.
	if err := json.Unmarshal(data, &s.ns); err != nil || s.ns == nil {
		log.Printf("warning: failed to parse chat-colors.json, starting fresh")
		s.ns = map[string]map[string]int{}
	}
	return s
}

func (s *FileChatColorStore) path() string { return filepath.Join(s.dir, "chat-colors.json") }

// commit writes next to disk and only then makes it the live map, so a failed
// write leaves memory and disk agreeing. Caller holds the lock.
func (s *FileChatColorStore) commit(next map[string]map[string]int) error {
	data, err := json.MarshalIndent(next, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(s.dir, 0700); err != nil {
		return err
	}
	if err := os.WriteFile(s.path(), data, 0600); err != nil {
		return err
	}
	s.ns = next
	return nil
}

// with returns a copy of the store with the given names set in one workspace
// and the dropped ones removed.
func (s *FileChatColorStore) with(ns string, set map[string]int, dropped ...string) map[string]map[string]int {
	next := make(map[string]map[string]int, len(s.ns)+1)
	for k, v := range s.ns {
		next[k] = v
	}
	copied := make(map[string]int, len(s.ns[ns])+len(set))
	for name, hue := range s.ns[ns] {
		copied[name] = hue
	}
	for _, name := range dropped {
		delete(copied, name)
	}
	for name, hue := range set {
		copied[name] = hue
	}
	next[ns] = copied
	return next
}

func (s *FileChatColorStore) Ensure(ns string, names []string) (map[string]int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out, added, dropped := assignChatHues(s.ns[ns], names)
	if len(added) == 0 {
		return out, nil
	}
	if err := s.commit(s.with(ns, added, dropped...)); err != nil {
		return nil, err
	}
	return out, nil
}

func (s *FileChatColorStore) Set(ns, name string, hue int, peers []string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	drop, err := chatColorSetPlan(s.ns[ns], name, hue, peers)
	if err != nil {
		return err
	}
	if drop != "" {
		return s.commit(s.with(ns, map[string]int{name: hue}, drop))
	}
	return s.commit(s.with(ns, map[string]int{name: hue}))
}
