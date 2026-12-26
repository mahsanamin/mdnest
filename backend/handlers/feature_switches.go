package handlers

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/store"
)

// Feature switches: the optional features a superadmin can turn on and off
// from the Features screen while the server runs. The ENABLE_* value from the
// config file is the default, a saved switch overrides it, and a reset removes
// the saved value again.
//
// Only features that can really change while running are here. The others
// (agents, live collaboration, pages, MCP) are set up at startup and stay in
// the config file. A feature that is off refuses its routes: main.go registers
// them all and routes.go checks On for each request.

// FeatureOff answers a request for a feature that is switched off. The status
// stays 404, as before there were switches, so older clients see no change.
// featureOff names the feature: without it a client could not tell chats that
// are off from one deleted chat, and an agent left its chat for good.
func FeatureOff(w http.ResponseWriter, key string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusNotFound)
	json.NewEncoder(w).Encode(map[string]string{
		"error":      featureNames[key] + " is turned off on this server. Nothing was deleted. A superadmin can turn it on.",
		"featureOff": key,
	})
}

// featureNames as the Features screen writes them.
var featureNames = map[string]string{
	FeatureChat:       "Chats",
	FeatureNotesFirst: "Notes First",
	FeatureTaskBoard:  "Task board",
	FeatureMarp:       "Slides",
	FeatureMarpThemes: "Shared slide themes",
	FeatureExcalidraw: "Drawings",
	FeatureApprovals:  "Agent approvals",
}

// Feature keys, the same names /api/config uses.
const (
	FeatureChat       = "chat"
	FeatureNotesFirst = "notesFirst"
	FeatureTaskBoard  = "taskBoard"
	FeatureMarp       = "marp"
	FeatureMarpThemes = "marpThemes"
	FeatureExcalidraw = "excalidraw"
	FeatureApprovals  = "agentApprovals"
)

// featureKeys in dependency order, with the config setting behind each.
var featureKeys = []struct{ key, setting string }{
	{FeatureChat, "ENABLE_CHAT"},
	{FeatureNotesFirst, "ENABLE_NOTES_FIRST"},
	{FeatureTaskBoard, "ENABLE_TASK_BOARD"},
	{FeatureMarp, "ENABLE_MARP"},
	{FeatureMarpThemes, "ENABLE_MARP_THEMES"},
	{FeatureExcalidraw, "ENABLE_EXCALIDRAW"},
	{FeatureApprovals, "ENABLE_AGENT_APPROVALS"},
}

// FeatureRefresh is how often a multi-mode server looks for a switch changed
// on another replica: one small SELECT each time. Single mode has one process
// and never polls.
const FeatureRefresh = 5 * time.Second

// FeatureSwitchesConfig describes this server to NewFeatureSwitches.
type FeatureSwitchesConfig struct {
	Store       store.FeatureSettingStore
	Setting     func(name string) string // the config file's value, "" when unset
	Role        string                   // MDNEST_ROLE
	StorageKind string
	MultiMode   bool
	SingleUser  string // who a single-mode change is logged as
	// ThemesKept says whether slide themes would survive a rebuild here
	// (PathSurvivesRebuild). nil means yes.
	ThemesKept func() bool
}

type featureState struct {
	saved map[string]store.FeatureSetting
	on    map[string]bool
}

// FeatureSwitches holds the value in effect for each switchable feature.
type FeatureSwitches struct {
	cfg     FeatureSwitchesConfig
	state   atomic.Pointer[featureState]
	mu      sync.Mutex // one store read or write plus apply at a time
	hooks   map[string][]func(on bool)
	waiting func() int // approval requests that turning approvals off drops
}

// NewFeatureSwitches loads the saved switches. A store that cannot be read
// must not stop the server: it starts on the config file's values.
func NewFeatureSwitches(cfg FeatureSwitchesConfig) *FeatureSwitches {
	f := &FeatureSwitches{cfg: cfg, hooks: map[string][]func(bool){}}
	saved, err := cfg.Store.All()
	if err != nil {
		log.Printf("WARNING: feature switches could not be read, using the config file's values: %v", err)
		saved = nil
	}
	f.state.Store(&featureState{saved: saved, on: f.resolve(saved)})
	return f
}

// setting is what a feature is set to before its needs are looked at: the
// saved switch, or the config file.
func (f *FeatureSwitches) setting(key, name string, saved map[string]store.FeatureSetting) string {
	if s, ok := saved[key]; ok {
		if s.On {
			return "true"
		}
		return "false"
	}
	return f.cfg.Setting(name)
}

// resolve works out the value in effect. A feature whose needs are missing is
// off whatever its own switch says, and comes back when they do.
func (f *FeatureSwitches) resolve(saved map[string]store.FeatureSetting) map[string]bool {
	raw := map[string]string{}
	for _, k := range featureKeys {
		raw[k.key] = f.setting(k.key, k.setting, saved)
	}
	chat := ChatEnabled(raw[FeatureChat], f.cfg.Role)
	marp := raw[FeatureMarp] == "true"
	return map[string]bool{
		FeatureChat:       chat,
		FeatureNotesFirst: NotesFirstEnabled(raw[FeatureNotesFirst], chat, f.cfg.Role, f.cfg.StorageKind),
		FeatureTaskBoard:  raw[FeatureTaskBoard] == "true",
		FeatureMarp:       marp,
		FeatureMarpThemes: marp && raw[FeatureMarpThemes] == "true",
		FeatureExcalidraw: raw[FeatureExcalidraw] == "true",
		FeatureApprovals:  ApprovalsEnabled(raw[FeatureApprovals], f.cfg.Role),
	}
}

// configValue is what the config file alone asks for.
func (f *FeatureSwitches) configValue(key, name string) bool {
	switch v := f.cfg.Setting(name); key {
	case FeatureChat:
		return ChatEnabled(v, f.cfg.Role)
	case FeatureNotesFirst:
		return NotesFirstEnabled(v, true, "single", "local")
	case FeatureApprovals:
		return ApprovalsEnabled(v, "single")
	default:
		return v == "true"
	}
}

// unavailable says why a feature cannot be turned on here, or "".
func (f *FeatureSwitches) unavailable(key string, on map[string]bool) string {
	switch {
	case key == FeatureApprovals && f.cfg.Role == "app":
		return "Not available on a server that runs several backend copies (MDNEST_ROLE=app)."
	case key == FeatureNotesFirst && f.cfg.Role == "app":
		return "Not available on a server that runs several backend copies (MDNEST_ROLE=app)."
	case key == FeatureNotesFirst && f.cfg.StorageKind != "local":
		return "Needs notes kept as local files (STORAGE_BACKEND=local)."
	case key == FeatureNotesFirst && !on[FeatureChat]:
		return "Needs Chats. Turn Chats on first."
	case key == FeatureMarpThemes && !on[FeatureMarp]:
		return "Needs Slides. Turn Slides on first."
	case key == FeatureMarpThemes && f.cfg.Role != "app" && !on[key] && !f.configValue(key, "ENABLE_MARP_THEMES") && f.cfg.ThemesKept != nil && !f.cfg.ThemesKept():
		return "Needs a storage volume, or the next rebuild would delete the themes. On the server, run ./mdnest-server reload. With your own Compose file, add the mdnest-marp-themes volume as the setup guide shows, then run docker compose up -d."
	}
	return ""
}

// On reports whether a feature is on now. Cheap: called on every request.
func (f *FeatureSwitches) On(key string) bool { return f.state.Load().on[key] }

// OnChange runs fn after a feature's value in effect changes. fn must not
// change a switch itself.
func (f *FeatureSwitches) OnChange(key string, fn func(on bool)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.hooks[key] = append(f.hooks[key], fn)
}

// SetWaiting supplies the number of approval requests waiting for an answer.
func (f *FeatureSwitches) SetWaiting(fn func() int) { f.waiting = fn }

// refreshLocked reads the store and applies what it says. Callers hold f.mu,
// so an older read can never land on top of a newer change.
func (f *FeatureSwitches) refreshLocked() error {
	saved, err := f.cfg.Store.All()
	if err != nil {
		return err
	}
	before := f.state.Load().on
	next := &featureState{saved: saved, on: f.resolve(saved)}
	f.state.Store(next)
	for _, k := range featureKeys {
		if before[k.key] != next.on[k.key] {
			for _, fn := range f.hooks[k.key] {
				fn(next.on[k.key])
			}
		}
	}
	return nil
}

// Watch keeps a multi-mode server in step with its replicas until ctx ends.
// It does nothing in single mode. While the database cannot be reached the
// last known values stay.
func (f *FeatureSwitches) Watch(ctx context.Context, every time.Duration) {
	if f.cfg.MultiMode {
		go f.watch(ctx, every)
	}
}

func (f *FeatureSwitches) watch(ctx context.Context, every time.Duration) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	failing := false
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		f.mu.Lock()
		err := f.refreshLocked()
		f.mu.Unlock()
		if err != nil && !failing {
			log.Printf("feature switches: could not be refreshed, keeping the last known values: %v", err)
		}
		failing = err != nil
	}
}

type featureView struct {
	Key       string `json:"key"`
	Setting   string `json:"setting"`
	On        bool   `json:"on"`      // the value in effect
	Default   bool   `json:"default"` // what the config file says
	Saved     *bool  `json:"saved"`   // the saved switch, null when there is none
	UpdatedBy string `json:"updatedBy,omitempty"`
	UpdatedAt string `json:"updatedAt,omitempty"`
	Reason    string `json:"reason,omitempty"`  // why it cannot be turned on here
	Waiting   int    `json:"waiting,omitempty"` // approval requests dropped by turning it off
}

func (f *FeatureSwitches) write(w http.ResponseWriter) {
	st := f.state.Load()
	list := []featureView{}
	for _, k := range featureKeys {
		v := featureView{Key: k.key, Setting: k.setting, On: st.on[k.key],
			Default: f.configValue(k.key, k.setting), Reason: f.unavailable(k.key, st.on)}
		if s, ok := st.saved[k.key]; ok {
			on := s.On
			v.Saved, v.UpdatedBy, v.UpdatedAt = &on, s.UpdatedBy, s.UpdatedAt.UTC().Format(time.RFC3339)
		}
		if k.key == FeatureApprovals && v.On && f.waiting != nil {
			v.Waiting = f.waiting()
		}
		list = append(list, v)
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(map[string]any{"features": list})
}

func featureError(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(map[string]string{"error": msg})
}

// caller names a superadmin, or says no. In multi mode a request without a
// user is a token that maps to nobody. Single mode has one user, who owns the
// server.
func (f *FeatureSwitches) caller(r *http.Request) (string, bool) {
	uc := middleware.UserFromContext(r.Context())
	if uc == nil {
		return f.cfg.SingleUser, !f.cfg.MultiMode
	}
	return uc.Username, uc.Role == "superadmin"
}

// Handle serves /api/admin/features, for superadmins only.
//
//	GET                       every switch, with its default and saved value
//	PUT    {"key","on"}       save a switch
//	DELETE ?key=              remove the saved value: the config file applies
func (f *FeatureSwitches) Handle(w http.ResponseWriter, r *http.Request) {
	who, ok := f.caller(r)
	if !ok {
		featureError(w, http.StatusForbidden, "superadmin access required")
		return
	}
	var body struct {
		Key string `json:"key"`
		On  *bool  `json:"on"`
	}
	if r.Method == http.MethodPut { // read before the lock: a client can be slow
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&body); err != nil || body.On == nil || !isFeatureKey(body.Key) {
			featureError(w, http.StatusBadRequest, "key must name a feature that can be switched, and on must be true or false")
			return
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	switch r.Method {
	case http.MethodGet:
		// Another replica may have just changed one.
		if err := f.refreshLocked(); err != nil {
			log.Printf("feature switches: read: %v", err)
			featureError(w, http.StatusInternalServerError, "the saved switches could not be read")
			return
		}
	case http.MethodPut:
		if err := f.refreshLocked(); err != nil {
			log.Printf("feature switches: read: %v", err)
			featureError(w, http.StatusInternalServerError, "the saved switches could not be read")
			return
		}
		if why := f.unavailable(body.Key, f.state.Load().on); *body.On && why != "" {
			featureError(w, http.StatusConflict, why)
			return
		}
		s := store.FeatureSetting{On: *body.On, UpdatedBy: who, UpdatedAt: time.Now().UTC()}
		if !f.save(w, func() error { return f.cfg.Store.Set(body.Key, s) }) {
			return
		}
		log.Printf("feature switch: %s set to %t by %q", body.Key, *body.On, who)
	case http.MethodDelete:
		key := r.URL.Query().Get("key")
		if !isFeatureKey(key) {
			featureError(w, http.StatusBadRequest, "key must name a feature that can be switched")
			return
		}
		if !f.save(w, func() error { return f.cfg.Store.Reset(key) }) {
			return
		}
		log.Printf("feature switch: %s reset to the config file's value by %q", key, who)
	default:
		featureError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	f.write(w)
}

func (f *FeatureSwitches) save(w http.ResponseWriter, change func() error) bool {
	err := change()
	if err == nil {
		err = f.refreshLocked()
	}
	if err != nil {
		log.Printf("feature switches: save: %v", err)
		featureError(w, http.StatusInternalServerError, "the switch could not be saved")
		return false
	}
	return true
}

func isFeatureKey(key string) bool {
	for _, k := range featureKeys {
		if k.key == key {
			return true
		}
	}
	return false
}
