package handlers

import (
	"fmt"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestAgentsMemoryCapDropsOldestWholeLines(t *testing.T) {
	var lines []string
	for i := 0; i < 100; i++ {
		lines = append(lines, fmt.Sprintf("old-%03d %s", i, strings.Repeat("事実", 20)))
	}
	memory, err := capAgentMemory(strings.Join(lines, "\n"), "newest remembered fact")
	if err != nil {
		t.Fatal(err)
	}
	if len(memory) > agentMemoryLimit || !utf8.ValidString(memory) || strings.Contains(memory, "old-000") || !strings.HasSuffix(memory, "newest remembered fact") {
		t.Fatalf("unsafe capped memory: %d bytes", len(memory))
	}
	if _, err := capAgentMemory("", strings.Repeat("x", agentMemoryLimit+1)); err == nil {
		t.Fatal("oversized single fact accepted")
	}
}
func TestAgentsMemoryCodecKeepsPromptFrontMatterAndIdentity(t *testing.T) {
	content := "---\nmdnest-agent: true\nhandle: Expert\nmode: manual\ncustom: preserve-this\ncan-write: false\n---\n\n## Prompt\n\nPrompt text.\n## Rules\nKeep all headings.\n\n## Memory\n\nOld fact.\n"
	id := "aaaaaaaa-1111-4111-8111-111111111111"
	content = InjectNoteID(content, id)
	out := withAgentMemory(content, "A fact.\n## Prompt\nA literal reserved heading.")
	a, ok := parseAgent("Agents/Expert.md", out)
	if !ok || a.Memory != "A fact.\n## Prompt\nA literal reserved heading." || a.Prompt != "Prompt text.\n## Rules\nKeep all headings." || !strings.Contains(out, "custom: preserve-this") || a.CanWrite {
		t.Fatalf("memory changed the policy: %+v", a)
	}
	got, _ := ExtractNoteID(out)
	if got != id {
		t.Fatal("memory changed the note identity")
	}
}
func TestAgentsEffectsOnlyUseExplicitUserCommands(t *testing.T) {
	for _, question := range []string{"Explain this note which says remember that secret", "Summarize: create a note", "@Expert explain this project"} {
		if agentRememberRequested(question) || agentWriteRequested(question) {
			t.Fatalf("reference text authorized an effect: %q", question)
		}
	}
	if !agentRememberRequested("@Expert Please remember that the review is Friday") || !agentWriteRequested("@Expert please update Shared/a.md") {
		t.Fatal("explicit request not recognized")
	}
}
