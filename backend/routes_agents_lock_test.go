package main

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

const lockRoom = "Agents/room.md"

// within stops the whole test run when fn never returns. It panics in its own
// goroutine, because a plain failure would hang: the test server's cleanup
// waits for the stuck request.
func within(t *testing.T, what string, fn func()) {
	t.Helper()
	timer := time.AfterFunc(10*time.Second, func() {
		panic(what + " never answered: the agent definition lock is stuck")
	})
	defer timer.Stop()
	fn()
}

// An ordinary chat may live under Agents/. A call there that fails at once
// posts its notice while the request still held the definition lock, and
// waited for itself: no workspace could use agents until a restart.
func TestAgentsFailedCallInAChatUnderAgentsDoesNotLockUp(t *testing.T) {
	for _, route := range []string{"/api/chat", "/api/agents/ask"} {
		t.Run(strings.TrimPrefix(route[strings.LastIndex(route, "/"):], "/"), func(t *testing.T) {
			ts, _, admin := chatflowFixture(t)
			seedAgent(t, ts, "alpha", lockRoom, "---\nmdnest-chat: true\ntitle: Room\n---\n")
			seedAgent(t, ts, "alpha", "Agents/Guide.md", chatflowAgent("Guide", "manual", "Explain notes."))
			seedAgent(t, ts, "alpha", "Agents/Owl.md", chatflowAgent("Owl", "login", "Explain notes."))
			url, text := route+"?ns=alpha&path="+lockRoom, "@Guide @Owl hello"
			if route == "/api/agents/ask" {
				url, text = url+"&handle=Owl", "hello"
			}
			within(t, route, func() {
				code, body := ts.do(admin, "POST", url, strings.NewReader(text), "text/plain")
				if code != 200 && code != 201 {
					t.Errorf("%s: %d %s", route, code, body)
				}
			})
			if room := chatflowFile(t, ts, lockRoom); !strings.Contains(room, "Owl could not answer") {
				t.Fatalf("the failure was not posted:\n%s", room)
			}
			within(t, "the agent list", func() {
				code, body := ts.do(admin, "GET", "/api/agents?ns=alpha", nil, "")
				var out any
				if code != 200 || json.Unmarshal([]byte(body), &out) != nil {
					t.Errorf("list: %d %s", code, body)
				}
			})
		})
	}
}

// A request whose body arrives slowly must not hold the lock while it waits.
func TestAgentsSlowBodyDoesNotHoldTheDefinitionLock(t *testing.T) {
	ts, _, admin := chatflowFixture(t)
	seedAgent(t, ts, "alpha", lockRoom, "---\nmdnest-chat: true\ntitle: Room\n---\n")
	body, send := io.Pipe()
	posted := make(chan int, 1)
	go func() {
		code, _ := ts.do(admin, "POST", "/api/chat?ns=alpha&path="+lockRoom, body, "text/plain")
		posted <- code
	}()
	if _, err := send.Write([]byte("hello ")); err != nil {
		t.Fatal(err)
	}
	time.Sleep(200 * time.Millisecond) // let the request reach the handler
	within(t, "the agent list", func() {
		if code, out := ts.do(admin, http.MethodGet, "/api/agents?ns=alpha", nil, ""); code != 200 {
			t.Errorf("list: %d %s", code, out)
		}
	})
	_, _ = send.Write([]byte("there"))
	send.Close()
	within(t, "the slow post", func() {
		if code := <-posted; code != 201 {
			t.Errorf("slow post: %d", code)
		}
	})
	if room := chatflowFile(t, ts, lockRoom); !strings.Contains(room, "hello there") {
		t.Fatalf("the slow post lost text:\n%s", room)
	}
}
