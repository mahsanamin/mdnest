package handlers

import (
	"strings"
	"testing"
)

func TestWithoutRemoteImages(t *testing.T) {
	const evil = "https://other.example/?q=words"
	for in, want := range map[string]string{
		// Kept.
		"![a](img.png) ![b](/api/files/ws/b.png \"title\") ![c](<my pic.png>) ![d](a(1).png)": "",
		"![nod](gif:nod) and wow!! [link](" + evil + ")":                                      "",
		"![a][r]\n\n[r]: img.png":                         "",
		"let v = vec![1, 2];":                             "",
		"a < b, i<3, <br> <b>x</b> <kbd>":                 "",
		"`List<String>` <details><summary>more</summary>": "",
		"<div class=\"x\" id='y'> <img src=\"img.png\">":  "",
		"<https://other.example/page> <#top>":             "",
		// Turned into links.
		"![a](" + evil + ")":                           "[a](" + evil + ")",
		"!![a](" + evil + ")":                          "[a](" + evil + ")",
		"![a](//other.example/x)":                      "[a](//other.example/x)",
		"![a](/\\other.example/x)":                     "[a](/\\other.example/x)",
		"![a](HTTPS:other.example)":                    "[a](HTTPS:other.example)",
		"![a](&#104;ttps&colon;//other.example)":       "[a](&#104;ttps&colon;//other.example)",
		"![a\nb](" + evil + ")":                        "[a\nb](" + evil + ")",
		"![a [b] c](" + evil + ")":                     "[a [b] c](" + evil + ")",
		"![a`](img.png)`](" + evil + ")":               "[a`](img.png)`](" + evil + ")",
		"![o ![i](img.png)](" + evil + ")":             "[o ![i](img.png)](" + evil + ")",
		"![a](approval:0123456789abcdef)":              "[a](approval:0123456789abcdef)",
		"![a][r] ![r] ![r][]\n\n[r]: " + evil:          "[a][r] [r] [r][]\n\n[r]: " + evil,
		"![r]\n\n> [r]:\n> " + evil:                    "[r]\n\n> [r]:\n> " + evil,
		"![r]\r\n\r\n[r]:\r" + evil:                    "[r]\n\n[r]:\n" + evil,
		"![r]\n\n[r]: img.png\n[s]: " + evil:           "[r]\n\n[r]: img.png\n[s]: " + evil,
		"```\n![a](" + evil + ")\n```":                 "```\n[a](" + evil + ")\n```",
		"![ok](img.png) ![a](" + evil + ")\n\nvec![1]": "![ok](img.png) [a](" + evil + ")\n\nvec![1]",
		// No longer tags.
		"<img src=x>":                                  "< img src=x>",
		"<IMG\nsrc='" + evil + "'>":                    "< IMG\nsrc='" + evil + "'>",
		"<img srcset=\"a.png, //other.example/b 2x\">": "< img srcset=\"a.png, //other.example/b 2x\">",
		"<div style=\"background:url(x)\">":            "< div style=\"background:url(x)\">",
		"<style>@import '//other.example';</style>":    "< style>@import '//other.example';< /style>",
		"<svg><image href=\"" + evil + "\"/></svg>":    "<svg>< image href=\"" + evil + "\"/></svg>",
		"<div style=\"\n\n;background:url(x)\">":       "< div style=\"\n\n;background:url(x)\">",
		"!<!-- x -->[a](" + evil + ")":                 "!< !-- x -->[a](" + evil + ")",
		"<img src=\"/\t/other.example/x\">":            "< img src=\"/\t/other.example/x\">",
		"<img/src=\"" + evil + "\">":                   "< img/src=\"" + evil + "\">",
	} {
		if want == "" {
			want = in
		}
		if got := withoutRemoteImages(in); got != want {
			t.Errorf("%q\n got %q\nwant %q", in, got, want)
		}
	}
	// Linear, whatever the text.
	for _, part := range []string{"![", "<a ", "!", "![a](", "<a b=\"", "]:", "![\n\n"} {
		withoutRemoteImages(strings.Repeat(part, agentAnswerLimit/len(part)))
	}
}

func TestAgentNoteLinkTextIsInert(t *testing.T) {
	got := agentNoteLink("ws", "Shared/![x](y) @Beta <b>`.md")
	for _, bad := range []string{"![", "@Beta", " <b>"} {
		if strings.Contains(got, bad) {
			t.Errorf("%q works in %s", bad, got)
		}
	}
}

func TestAgentWriteRequestNamesTheNote(t *testing.T) {
	for question, note := range map[string]string{
		"edit Shared/a.md":                                         "Shared/a.md",
		"@Expert please update Shared/a.md":                        "Shared/a.md",
		"Please, @Expert: edit `Shared/My plan.md`, add a line":    "Shared/My plan.md",
		"edit \"Shared/Notes on launch.md\"":                       "Shared/Notes on launch.md",
		"update [Launch](#ws/Shared/My%20plan.md)":                 "ws/Shared/My plan.md",
		"save this to Shared/a.md":                                 "Shared/a.md",
		"append a line to the note Shared/a.md":                    "Shared/a.md",
		"create a note called Shared/New.md":                       "Shared/New.md",
		"Create a note in Shared":                                  "",
		"Create or edit a knowledge note as requested":             "",
		"create a note about Shared/a.md":                          "",
		"edit Shared/a.md: the launch is on Friday":                "Shared/a.md",
		"create Shared/A.md with sample data, @Alpha ask @Beta to": "Shared/A.md",
	} {
		if got := parseAgentWriteRequest(question); !got.ok || got.note != note {
			t.Errorf("%s: %+v", question, got)
		}
	}
	for _, question := range []string{
		"", "@Expert", "please", "update", "update the plan", "update me on Shared/a.md", "@Expert update us on the note",
		"write a summary of Shared/a.md", "change of plan in Shared/a.md", "edit Shared/a.md?", "edit Shared/a.md？",
		"edit Shared/a.md, is that possible", "update note: what changed in Shared/a.md", "save time and read Shared/a.md",
		"save to read later: Shared/a.md", "can you edit Shared/a.md", "I will edit Shared/a.md", "updated Shared/a.md",
	} {
		if got := parseAgentWriteRequest(question); got.ok {
			t.Errorf("%s is a permission: %+v", question, got)
		}
	}
}

func TestAgentRefusedNoteSuggestsWordsThatWork(t *testing.T) {
	for _, p := range []string{"", "Shared/a.md", "Shared/My plan.md"} {
		for _, verb := range []string{"edit", "create"} {
			text := agentRefusedNote("", p, verb)
			words := strings.Split(text, "`")[1]
			if got := parseAgentWriteRequest(words); !got.ok || got.note == "" || (p != "" && got.note != p) {
				t.Errorf("%s: %+v", words, got)
			}
		}
	}
}
