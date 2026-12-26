package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/store"
)

// memFeatures is a switch store in memory, shared between "replicas".
type memFeatures struct {
	mu    sync.Mutex
	m     map[string]store.FeatureSetting
	fail  bool
	reads int
}

func (s *memFeatures) All() (map[string]store.FeatureSetting, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.reads++
	if s.fail {
		return nil, errors.New("down")
	}
	out := map[string]store.FeatureSetting{}
	for k, v := range s.m {
		out[k] = v
	}
	return out, nil
}
func (s *memFeatures) Set(k string, v store.FeatureSetting) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.fail {
		return errors.New("down")
	}
	if s.m == nil {
		s.m = map[string]store.FeatureSetting{}
	}
	s.m[k] = v
	return nil
}
func (s *memFeatures) Reset(k string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.m, k)
	return nil
}

func testSwitches(s store.FeatureSettingStore, multi bool, role string, conf map[string]string) *FeatureSwitches {
	return NewFeatureSwitches(FeatureSwitchesConfig{Store: s, Setting: func(n string) string { return conf[n] },
		Role: role, StorageKind: "local", MultiMode: multi, SingleUser: "owner"})
}

func switchCall(f *FeatureSwitches, uc *middleware.UserContext, method, target, body string) (int, map[string]featureView, string) {
	r := httptest.NewRequest(method, "/api/admin/features"+target, strings.NewReader(body))
	if uc != nil {
		r = middleware.WithUser(r, uc)
	}
	w := httptest.NewRecorder()
	f.Handle(w, r)
	var out struct {
		Features []featureView `json:"features"`
		Error    string        `json:"error"`
	}
	json.Unmarshal(w.Body.Bytes(), &out)
	byKey := map[string]featureView{}
	for _, v := range out.Features {
		byKey[v.Key] = v
	}
	return w.Code, byKey, out.Error
}

func TestFeatureSwitchDefaultsAreTheConfigFile(t *testing.T) {
	f := testSwitches(&memFeatures{}, false, "single", nil)
	for _, k := range featureKeys {
		if want := k.key == FeatureChat; f.On(k.key) != want {
			t.Errorf("%s with nothing set: %t", k.key, f.On(k.key))
		}
	}
	conf := map[string]string{"ENABLE_CHAT": "false", "ENABLE_TASK_BOARD": "true", "ENABLE_MARP_THEMES": "true", "ENABLE_NOTES_FIRST": "true"}
	f = testSwitches(&memFeatures{}, false, "single", conf)
	if f.On(FeatureChat) || !f.On(FeatureTaskBoard) || f.On(FeatureMarpThemes) || f.On(FeatureNotesFirst) {
		t.Fatalf("got %v", f.state.Load().on)
	}
	if f = testSwitches(&memFeatures{fail: true}, false, "single", conf); !f.On(FeatureTaskBoard) || f.On(FeatureChat) {
		t.Fatal("a store that cannot be read must leave the config file's values")
	}
}

func TestFeatureSwitchSetAndReset(t *testing.T) {
	f := testSwitches(&memFeatures{}, false, "single", map[string]string{"ENABLE_TASK_BOARD": "true"})
	var seen []bool
	f.OnChange(FeatureTaskBoard, func(on bool) { seen = append(seen, on) })

	code, list, _ := switchCall(f, nil, "PUT", "", `{"key":"taskBoard","on":false}`)
	v := list["taskBoard"]
	if code != 200 || v.On || !v.Default || v.Saved == nil || *v.Saved || v.UpdatedBy != "owner" || v.UpdatedAt == "" || f.On(FeatureTaskBoard) {
		t.Fatalf("off: %d %+v", code, v)
	}
	code, list, _ = switchCall(f, nil, "DELETE", "?key=taskBoard", "")
	if v = list["taskBoard"]; code != 200 || !v.On || v.Saved != nil || v.UpdatedBy != "" || !f.On(FeatureTaskBoard) {
		t.Fatalf("reset: %d %+v", code, v)
	}
	if len(seen) != 2 || seen[0] || !seen[1] {
		t.Fatalf("change hook saw %v", seen)
	}
}

func TestFeatureSwitchRefusals(t *testing.T) {
	s := &memFeatures{}
	f := testSwitches(s, false, "single", nil)
	for _, body := range []string{``, `{}`, `{"key":"chat"}`, `{"key":"agents","on":true}`, `{"key":"liveCollab","on":true}`, `{"key":"chat","on":"yes"}`} {
		if code, _, _ := switchCall(f, nil, "PUT", "", body); code != 400 {
			t.Errorf("PUT %s = %d, want 400", body, code)
		}
	}
	if code, _, _ := switchCall(f, nil, "DELETE", "?key=nope", ""); code != 400 {
		t.Errorf("DELETE unknown = %d", code)
	}
	if code, _, _ := switchCall(f, nil, "POST", "", "{}"); code != 405 {
		t.Errorf("POST = %d", code)
	}
	if len(s.m) != 0 {
		t.Fatalf("a refused change was saved: %v", s.m)
	}
	s.fail = true
	if code, _, _ := switchCall(f, nil, "PUT", "", `{"key":"marp","on":true}`); code != 500 || f.On(FeatureMarp) {
		t.Fatalf("store down: %d, on=%t", code, f.On(FeatureMarp))
	}
}

func TestFeatureSwitchOnlySuperadmin(t *testing.T) {
	s := &memFeatures{}
	f := testSwitches(s, true, "single", nil)
	for name, uc := range map[string]*middleware.UserContext{
		"collaborator":  {ID: 2, Username: "bob", Role: "collaborator"},
		"admin":         {ID: 3, Username: "ann", Role: "admin"},
		"unknown token": nil,
	} {
		for _, c := range [][3]string{{"GET", "", ""}, {"PUT", "", `{"key":"marp","on":true}`}, {"DELETE", "?key=marp", ""}} {
			if code, list, _ := switchCall(f, uc, c[0], c[1], c[2]); code != http.StatusForbidden || len(list) != 0 {
				t.Errorf("%s %s = %d", name, c[0], code)
			}
		}
	}
	if len(s.m) != 0 || f.On(FeatureMarp) {
		t.Fatal("a refused change was applied")
	}
	code, list, _ := switchCall(f, &middleware.UserContext{ID: 1, Username: "root", Role: "superadmin"}, "PUT", "", `{"key":"marp","on":true}`)
	if code != 200 || list["marp"].UpdatedBy != "root" || !f.On(FeatureMarp) {
		t.Fatalf("superadmin: %d %+v", code, list["marp"])
	}
}

// Turning Chat off takes Notes First with it. Its own switch is kept, so it is
// back as it was once Chat is on again. The same for Slides and its themes.
func TestFeatureSwitchDependencies(t *testing.T) {
	for _, c := range []struct{ parent, child, reason string }{
		{FeatureChat, FeatureNotesFirst, "Chats"}, {FeatureMarp, FeatureMarpThemes, "Slides"},
	} {
		f := testSwitches(&memFeatures{}, false, "single", nil)
		put := func(key string, on bool) (int, map[string]featureView, string) {
			b, _ := json.Marshal(map[string]any{"key": key, "on": on})
			return switchCall(f, nil, "PUT", "", string(b))
		}
		put(c.parent, true)
		if code, _, _ := put(c.child, true); code != 200 || !f.On(c.child) {
			t.Fatalf("%s: %d", c.child, code)
		}
		var childOff bool
		f.OnChange(c.child, func(on bool) { childOff = !on })
		_, list, _ := put(c.parent, false)
		if f.On(c.child) || !childOff || !strings.Contains(list[c.child].Reason, c.reason) {
			t.Fatalf("%s stayed on without %s: %+v", c.child, c.parent, list[c.child])
		}
		if code, _, msg := put(c.child, true); code != 409 || !strings.Contains(msg, c.reason) {
			t.Fatalf("%s without %s = %d %q", c.child, c.parent, code, msg)
		}
		put(c.parent, true)
		if !f.On(c.child) {
			t.Fatalf("%s did not come back with %s", c.child, c.parent)
		}
	}
}

func TestFeatureSwitchAppReplica(t *testing.T) {
	saved := &memFeatures{m: map[string]store.FeatureSetting{FeatureApprovals: {On: true}, FeatureNotesFirst: {On: true}, FeatureChat: {On: true}}}
	f := testSwitches(saved, true, "app", nil)
	if f.On(FeatureApprovals) || f.On(FeatureNotesFirst) || !f.On(FeatureChat) {
		t.Fatalf("got %v", f.state.Load().on)
	}
	_, list, _ := switchCall(f, &middleware.UserContext{ID: 1, Role: "superadmin"}, "GET", "", "")
	for _, key := range []string{FeatureApprovals, FeatureNotesFirst} {
		if !strings.Contains(list[key].Reason, "MDNEST_ROLE=app") {
			t.Errorf("%s: %+v", key, list[key])
		}
	}
}

// Themes turned on without a volume behind them would be lost on a rebuild. An
// app replica has no volume of its own: its themes go to the writer's.
func TestFeatureSwitchThemesNeedStorage(t *testing.T) {
	for _, tc := range []struct {
		role string
		conf string
		kept bool
		want int
	}{{"single", "", false, 409}, {"single", "", true, 200}, {"single", "true", false, 200}, {"app", "", false, 200}} {
		f := NewFeatureSwitches(FeatureSwitchesConfig{Store: &memFeatures{}, Role: tc.role, StorageKind: "local", ThemesKept: func() bool { return tc.kept },
			Setting: func(n string) string {
				return map[string]string{"ENABLE_MARP": "true", "ENABLE_MARP_THEMES": tc.conf}[n]
			}})
		switchCall(f, nil, "PUT", "", `{"key":"marpThemes","on":false}`)
		if code, _, msg := switchCall(f, nil, "PUT", "", `{"key":"marpThemes","on":true}`); code != tc.want {
			t.Errorf("%+v: %d %s", tc, code, msg)
		}
	}
}

func TestUnderMount(t *testing.T) {
	const info = "1 0 0:1 / / rw - overlay overlay rw\n2 1 8:1 /a /data/notes/work rw - ext4 /dev/sda rw\n3 1 8:1 /b /data/secrets rw - ext4 /dev/sda rw\n"
	const volume = "4 1 8:1 /c /data/notes/.marp-themes rw - ext4 /dev/sda rw\n"
	const whole = "5 1 8:1 /d /data/notes rw - ext4 /dev/sda rw\n"
	const themes = "/data/notes/.marp-themes"
	if underMount(info, themes) || underMount(info+"6 1 8:1 /e /data/notes/.marp rw - ext4 x rw\n", themes) {
		t.Error("the container's own layer counted as storage")
	}
	if !underMount(info+volume, themes) || !underMount(info+whole, themes) {
		t.Error("a volume was not found")
	}
}

// A change on one replica reaches the others, and a database outage keeps the
// last known values.
func TestFeatureSwitchReplicas(t *testing.T) {
	s := &memFeatures{}
	a, b := testSwitches(s, true, "single", nil), testSwitches(s, true, "single", nil)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	b.Watch(ctx, 5*time.Millisecond)
	root := &middleware.UserContext{ID: 1, Username: "root", Role: "superadmin"}
	switchCall(a, root, "PUT", "", `{"key":"excalidraw","on":true}`)
	waitUntil(t, func() bool { return b.On(FeatureExcalidraw) })
	s.mu.Lock()
	s.fail, s.reads = true, 0
	s.mu.Unlock()
	waitUntil(t, func() bool { s.mu.Lock(); defer s.mu.Unlock(); return s.reads > 2 })
	if !b.On(FeatureExcalidraw) {
		t.Fatal("an outage turned a feature off")
	}
	s.mu.Lock()
	s.fail = false
	s.mu.Unlock()
	switchCall(a, root, "DELETE", "?key=excalidraw", "")
	waitUntil(t, func() bool { return !b.On(FeatureExcalidraw) })
}

func TestFeatureSwitchSingleModeNeverPolls(t *testing.T) {
	s := &memFeatures{}
	f := testSwitches(s, false, "single", nil)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	f.Watch(ctx, time.Millisecond)
	time.Sleep(50 * time.Millisecond)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.reads != 1 { // the one at startup
		t.Fatalf("single mode read the store %d times", s.reads)
	}
}

func waitUntil(t *testing.T, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(2 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatal("timed out")
}

func TestConfigReportsLiveSwitches(t *testing.T) {
	f := testSwitches(&memFeatures{}, false, "single", map[string]string{"ENABLE_NOTES_FIRST": "true"})
	h := NewConfigHandler("single", false, "", false)
	h.SetSwitches(f)
	get := func() map[string]any {
		w := httptest.NewRecorder()
		h.HandleConfig(w, httptest.NewRequest("GET", "/api/config", nil))
		var m map[string]any
		json.Unmarshal(w.Body.Bytes(), &m)
		return m
	}
	if c := get(); c["chat"] != true || c["notesFirst"] != true || c["marp"] != nil {
		t.Fatalf("before: %v", c)
	}
	switchCall(f, nil, "PUT", "", `{"key":"chat","on":false}`)
	switchCall(f, nil, "PUT", "", `{"key":"marp","on":true}`)
	if c := get(); c["chat"] != nil || c["notesFirst"] != nil || c["marp"] != true {
		t.Fatalf("after: %v", c)
	}
}
