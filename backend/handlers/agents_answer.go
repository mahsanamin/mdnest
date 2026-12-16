package handlers

import (
	"net/http"
	"net/url"
	"regexp"
	"strings"

	"github.com/mdnest/mdnest/backend/storage"
)

// What the server does to the text of an agent's answer before it is stored.
// All three modes pass through applyManagedAnswer, which calls cleanAgentAnswer.

// cleanAgentAnswer makes a model's text safe and useful to store in a chat.
func (h *AgentsHandler) cleanAgentAnswer(caller *http.Request, ns, text string) string {
	return h.repairNoteLinks(caller, ns, withoutRemoteImages(text))
}

// A reader's browser fetches every image in a message by itself, so the
// address of a remote image can carry note text to another host. The model
// may have been told to do that by a note it read.
//
// The rules below do not try to find out what is code and what is not: a
// wrong guess there would let an image through. They keep what is surely
// harmless and break the rest, so a code sample can lose a "!" or gain a space.

var (
	// An image written in the plainest way: ![alt](address "title").
	agentPlainImageRE = regexp.MustCompile("^!\\[[^\\[\\]`<\\n]*\\]\\(((?:[^\\s()<>]|\\([^\\s()<>]*\\))+|<[^<>\\n]+>)(?: +\"[^\"\\\\\\n]*\")?\\)")
	agentGifRE        = regexp.MustCompile(`^gif:[\w.-]+$`)
	agentBlankLineRE  = regexp.MustCompile(`\n[ \t]*\n`)
	// A tag that can load nothing: no attributes, or only plain ones whose
	// value cannot be an address on another host (agentLocalAddress).
	agentBareTagRE  = regexp.MustCompile(`^</?([A-Za-z][^\s<>"'=/:\\&]*)\s*/?>`)
	agentPlainTagRE = regexp.MustCompile(`^<([A-Za-z][A-Za-z0-9-]*)((?:\s+[A-Za-z][A-Za-z0-9-]*(?:="[^"<>]*"|='[^'<>]*')?)+)\s*/?>`)
	agentAttrRE     = regexp.MustCompile(`=(?:"([^"]*)"|'([^']*)')`)
	agentAutolinkRE = regexp.MustCompile("^<(?:https?|mailto):[^\\s<>\"'`]*>")
)

// agentLocalAddress reports whether an image address stays on this server.
// Anything a browser could read as another host is refused: a scheme, two
// slashes, a backslash (read as a slash), an entity, or a control character
// (dropped by the URL parser, so it can hide the second slash).
func agentLocalAddress(address string) bool {
	return address != "" && !strings.Contains(address, "//") && !strings.ContainsAny(address, `:\&<>`) &&
		strings.IndexFunc(address, func(r rune) bool { return r < ' ' || r == 0x7f }) < 0
}

func withoutRemoteImages(text string) string {
	text = strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n")
	// A definition can sit anywhere, so reference-style images are kept only
	// when every definition in the text is local.
	references := strings.Contains(text, "]:")
	localReferences := references
	for _, after := range strings.Split(text, "]:")[1:] {
		fields := strings.Fields(after)
		localReferences = localReferences && len(fields) > 0 && agentLocalAddress(strings.Trim(fields[0], "<>"))
	}
	var b strings.Builder
	b.Grow(len(text) + 64)
	paragraphEnd, inlineTarget := -1, -1
	for i := 0; i < len(text); {
		switch {
		case text[i] == '!' && i+1 < len(text) && (text[i+1] == '[' || text[i+1] == '!'):
			end := i
			for end < len(text) && text[end] == '!' {
				end++
			}
			if end == len(text) || text[end] != '[' {
				b.WriteString(text[i:end])
				i = end
				continue
			}
			if m := agentPlainImageRE.FindStringSubmatch(text[end-1:]); m != nil {
				if address := strings.Trim(m[1], "<>"); agentGifRE.MatchString(address) || agentLocalAddress(address) {
					b.WriteString(text[i : end-1])
					b.WriteString(m[0])
					i = end - 1 + len(m[0])
					continue
				}
			}
			// An image cannot run past a blank line. Text with no "](" before
			// it, such as vec![1, 2], is no image unless a definition makes it one.
			if end > paragraphEnd {
				paragraphEnd = len(text)
				if at := agentBlankLineRE.FindStringIndex(text[end:]); at != nil {
					paragraphEnd = end + at[0]
				}
				inlineTarget = strings.LastIndex(text[:paragraphEnd], "](")
			}
			if inlineTarget > end || (references && !localReferences) {
				b.WriteString("[") // all of the "!", or the one before would take its place
			} else {
				b.WriteString(text[i : end+1])
			}
			i = end + 1
		case text[i] == '<' && i+1 < len(text) && (text[i+1] == '/' || text[i+1] == '!' || text[i+1] == '?' || text[i+1]|0x20 >= 'a' && text[i+1]|0x20 <= 'z'):
			if tag := agentHarmlessTag(text[i:]); tag != "" {
				b.WriteString(tag)
				i += len(tag)
				continue
			}
			b.WriteString("< ") // shown as text, no longer a tag
			i++
		default:
			b.WriteByte(text[i])
			i++
		}
	}
	return b.String()
}

// agentHarmlessTag returns the tag text starts with when it can load nothing.
func agentHarmlessTag(text string) string {
	if tag := agentAutolinkRE.FindString(text); tag != "" {
		return tag
	}
	// What is inside a <style> is CSS, which can load by itself.
	if m := agentBareTagRE.FindStringSubmatch(text); m != nil && !strings.EqualFold(m[1], "style") {
		return m[0]
	}
	m := agentPlainTagRE.FindStringSubmatch(text)
	if m == nil || strings.EqualFold(m[1], "style") {
		return ""
	}
	for _, value := range agentAttrRE.FindAllStringSubmatch(m[2], -1) {
		if v := value[1] + value[2]; v != "" && !agentLocalAddress(v) {
			return ""
		}
	}
	return m[0]
}

// Links: models are told to write #workspace/path/to/note.md. Small ones leave
// out the workspace or the "#", and the link opens nothing.

// Code comes first in the pattern, so a link inside it is left alone.
var agentLinkRE = regexp.MustCompile("(?s:```.*?(?:```|$))|``[^\\n]*?``|!?\\[[^\\[\\]\\n]*\\]\\(((?:[^()\\n]|\\([^()\\n]*\\))+)\\)|`[^`\\n]*`")

func (h *AgentsHandler) repairNoteLinks(caller *http.Request, ns, text string) string {
	finder := agentNoteFinder{h: h, caller: caller, ns: ns}
	var b strings.Builder
	at := 0
	for _, m := range agentLinkRE.FindAllStringSubmatchIndex(text, -1) {
		if m[2] < 0 || text[m[0]] == '!' {
			continue
		}
		if link := finder.repair(text[m[2]:m[3]]); link != "" {
			b.WriteString(text[at:m[2]])
			b.WriteString(link)
			at = m[3]
		}
	}
	b.WriteString(text[at:])
	return b.String()
}

// agentNoteFinder finds the one note an incomplete path stands for, among the
// notes the person asking may read. The workspace is listed at most once.
type agentNoteFinder struct {
	h          *AgentsHandler
	caller     *http.Request
	ns         string
	listed     bool
	notes      []string
	workspaces []string
}

func (f *agentNoteFinder) list() {
	if f.listed {
		return
	}
	f.listed = true
	ctx := f.caller.Context()
	f.workspaces, _ = f.h.store.ListNamespaces(ctx)
	err := f.h.store.Walk(ctx, f.ns, "", func(p string, info storage.FileInfo) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if info.IsDir {
			if p != "" && p != "." && strings.HasPrefix(p[strings.LastIndex(p, "/")+1:], ".") {
				return storage.SkipDir
			}
			return nil
		}
		if !info.IsSymlink && agentNoteName(p) && agentCanRead(f.caller, f.ns, p) {
			f.notes = append(f.notes, p)
		}
		return nil
	})
	if err != nil {
		f.notes = nil // half a list could make an ambiguous name look unique
	}
}

func agentNoteName(p string) bool { return strings.HasSuffix(strings.ToLower(p), ".md") }

// find returns the note p names, or "". A path with a folder is tried as the
// whole path first; after that it must be the end of exactly one note's path.
func (f *agentNoteFinder) find(p string) string {
	f.list()
	p = strings.TrimPrefix(strings.TrimPrefix(p, "./"), "/")
	if clean, ok := SafeRelPath(p); !ok || clean != p || !agentNoteName(p) {
		return ""
	}
	first, rest, nested := strings.Cut(p, "/")
	found, matches := "", 0
	for _, note := range f.notes {
		if nested && note == p {
			// alpha/a.md is also the full form of a.md in the workspace alpha.
			if first == f.ns && f.has(rest) {
				return ""
			}
			return note
		}
		if note == p || strings.HasSuffix(note, "/"+p) || (nested && first == f.ns && note == rest) {
			found = note
			matches++
		}
	}
	if matches != 1 {
		return ""
	}
	return found
}

func (f *agentNoteFinder) has(p string) bool {
	for _, note := range f.notes {
		if note == p {
			return true
		}
	}
	return false
}

// repair returns the working form of a link's address, or "" to leave it.
func (f *agentNoteFinder) repair(address string) string {
	p := strings.TrimSuffix(strings.TrimPrefix(strings.TrimSpace(address), "<"), ">")
	if strings.Contains(p, "//") || strings.ContainsAny(p, `:\"`) || !strings.Contains(strings.ToLower(p), ".md") {
		return ""
	}
	p, route := strings.TrimPrefix(p, "#"), strings.HasPrefix(p, "#")
	p, heading, hasHeading := strings.Cut(p, "#")
	p, err := url.PathUnescape(p)
	if err != nil || !agentNoteName(p) {
		return ""
	}
	f.list()
	first, rest, nested := strings.Cut(strings.TrimPrefix(p, "/"), "/")
	if route && nested && first == f.ns && f.has(rest) {
		return "" // already right
	}
	for _, other := range f.workspaces {
		if nested && first == other && other != f.ns {
			return "" // may well be a note over there
		}
	}
	note := f.find(p)
	if note == "" {
		return ""
	}
	link := agentNoteAddress(f.ns, note)
	if hasHeading {
		link += "#" + strings.ReplaceAll(heading, " ", "%20")
	}
	return link
}

// agentNoteAddress is the address of a note in the web app (hashRoute.js).
func agentNoteAddress(ns, p string) string {
	parts := strings.Split(p, "/")
	for i := range parts {
		parts[i] = strings.ReplaceAll(url.PathEscape(parts[i]), "@", "%40") // "@" would be a mention
	}
	return "#" + url.PathEscape(ns) + "/" + strings.Join(parts, "/")
}

// agentNoteLink links to a note with its path as the text. A model can choose
// the path, so nothing in it may work as Markdown, HTML or a mention.
func agentNoteLink(ns, p string) string {
	var label strings.Builder
	for _, r := range p {
		if strings.ContainsRune("\\`*[]<>!&~|", r) {
			label.WriteByte('\\')
		}
		if r == '@' {
			label.WriteString("&#64;")
			continue
		}
		label.WriteRune(r)
	}
	return "[" + label.String() + "](" + agentNoteAddress(ns, p) + ")"
}

// agentNamedNote resolves the note a person named in a request to change one.
func (h *AgentsHandler) agentNamedNote(caller *http.Request, ns, named string) string {
	finder := agentNoteFinder{h: h, caller: caller, ns: ns}
	return finder.find(named)
}
