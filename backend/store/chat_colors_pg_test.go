package store

import (
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

// These run against a real Postgres, which tests/check.sh starts for the Go
// step (MDNEST_TEST_POSTGRES=1 plus the usual POSTGRES_* settings). Without
// it they are skipped: the file store shares the rules but not the SQL, the
// lock or the read that takes no lock.
func chatColorDB(t *testing.T) *DB {
	t.Helper()
	if os.Getenv("MDNEST_TEST_POSTGRES") == "" {
		t.Skip("MDNEST_TEST_POSTGRES is not set")
	}
	db, err := Connect()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	for i := 0; i < 2; i++ { // a second run must change nothing
		if err := db.Migrate(); err != nil {
			t.Fatalf("migrate %d: %v", i+1, err)
		}
	}
	return db
}

func chatColorCount(t *testing.T, db *DB, ns string) (n int) {
	t.Helper()
	if err := db.QueryRow(`SELECT count(*) FROM chat_colors WHERE namespace = $1`, ns).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// Two pools stand in for two servers. Everyone must get the same answer for
// names met in a different order, and one free color goes to one name only.
func TestPostgresChatColorsAgreeAcrossServers(t *testing.T) {
	db1, db2 := chatColorDB(t), chatColorDB(t)
	ns := fmt.Sprintf("race-%d", time.Now().UnixNano())
	var wg sync.WaitGroup
	results := make([]map[string]int, 40)
	errs := make([]error, len(results))
	for i := range results {
		wg.Add(1)
		go func() {
			defer wg.Done()
			db, names := db1, []string{"Aa", "BB", "mina"}
			if i%2 == 1 {
				db, names = db2, []string{"mina", "BB", "Aa"}
			}
			results[i], errs[i] = NewPostgresChatColorStore(db).Ensure(ns, names)
		}()
	}
	wg.Wait()
	for i := range results {
		if errs[i] != nil || len(results[i]) != 3 || fmt.Sprint(results[i]) != fmt.Sprint(results[0]) {
			t.Fatalf("reader %d: %v (%v), first reader got %v", i, results[i], errs[i], results[0])
		}
	}
	chat := []string{"Aa", "BB", "mina"}
	// Without the workspace lock both requests read "free" and both win.
	for round := 0; round < 5; round++ {
		now, _ := NewPostgresChatColorStore(db1).Ensure(ns, chat)
		free := 0
		for used := true; used; {
			used = false
			for _, hue := range now {
				if hue == free {
					used, free = true, free+1
				}
			}
		}
		e := make([]error, 2)
		wg.Add(2)
		go func() { defer wg.Done(); e[0] = NewPostgresChatColorStore(db1).Set(ns, "Aa", free, chat) }()
		go func() { defer wg.Done(); e[1] = NewPostgresChatColorStore(db2).Set(ns, "BB", free, chat) }()
		wg.Wait()
		if (e[0] == nil) == (e[1] == nil) {
			t.Fatalf("round %d, two names asked for hue %d at once: %v | %v, exactly one must win", round, free, e[0], e[1])
		}
	}
}

func TestPostgresChatColorsHoldTheCapAndKeepRoomForRealNames(t *testing.T) {
	db := chatColorDB(t)
	s := NewPostgresChatColorStore(db)
	ns := fmt.Sprintf("caps-%d", time.Now().UnixNano())
	for round := 0; round < 15; round++ {
		names := []string{"nul\x00byte", "bad\xffutf8", strings.Repeat("x", maxChatColorNameLen+1)}
		for i := 0; i < 500; i++ {
			names = append(names, fmt.Sprintf("fake-%02d-%03d", round, i))
		}
		got, err := s.Ensure(ns, names)
		if err != nil || len(got) > maxChatColorsPerAsk {
			t.Fatalf("round %d: %d colors from one read (%v)", round, len(got), err)
		}
		if n := chatColorCount(t, db, ns); n > maxChatColorNames {
			t.Fatalf("round %d: %d rows, over the cap of %d", round, n, maxChatColorNames)
		}
	}
	team := []string{"mina", "omar"}
	got, err := s.Ensure(ns, team)
	if err != nil || len(got) != 2 {
		t.Fatalf("real names in a full workspace got %v (%v)", got, err)
	}
	if err := s.Set(ns, "late-arrival", (got["omar"]+90)%360, append(team, "late-arrival")); err != nil {
		t.Fatalf("a new name must be able to pick a color at the cap: %v", err)
	}
	if again, _ := s.Ensure(ns, team); again["mina"] != got["mina"] || again["omar"] != got["omar"] {
		t.Fatalf("the chat lost a color while room was made: %v then %v", got, again)
	}
	if n := chatColorCount(t, db, ns); n != maxChatColorNames {
		t.Fatalf("%d rows after making room, want %d", n, maxChatColorNames)
	}
	if err := s.Set(ns, "mina", 360, team); err == nil {
		t.Fatal("a hue outside 0..359 was stored")
	}
}

// A read that finds every name stored takes no lock, so it cannot queue
// behind another request that holds the workspace's lock.
func TestPostgresChatColorReadDoesNotWaitForTheWorkspaceLock(t *testing.T) {
	db := chatColorDB(t)
	s := NewPostgresChatColorStore(db)
	ns := fmt.Sprintf("lock-%d", time.Now().UnixNano())
	want, err := s.Ensure(ns, []string{"mina", "omar"})
	if err != nil {
		t.Fatal(err)
	}
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`SELECT pg_advisory_xact_lock(hashtext('chat_colors:' || $1))`, ns); err != nil {
		t.Fatal(err)
	}
	done := make(chan map[string]int, 1)
	go func() { got, _ := s.Ensure(ns, []string{"omar", "mina", "bad\xffutf8"}); done <- got }()
	select {
	case got := <-done:
		if fmt.Sprint(got) != fmt.Sprint(want) {
			t.Fatalf("got %v, want %v", got, want)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("a read of stored names waited for the workspace lock")
	}
}
