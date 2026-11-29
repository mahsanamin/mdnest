package store

import "testing"

func TestAskGrantCleanupIgnoresUnrelatedAndDifferentCasePaths(t *testing.T) {
	// With no database, an attempted DELETE would panic. These are not the
	// canonical service folder and must never query or revoke its grants.
	s := NewPostgresGrantStore(nil)
	for _, p := range []string{"/chats", "/CHATS", "/Chats_x", "/Shared", "/chats/ask-Expert-2.md"} {
		if err := s.DeleteAskChatGrants("notes", p); err != nil {
			t.Fatalf("cleanup %q: %v", p, err)
		}
	}
}
