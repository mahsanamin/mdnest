package handlers

import (
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"strings"
)

// When may an agent change something? Only when the person's message is plainly
// an instruction to do that. The rule is strict on purpose: "update me on
// Shared/a.md" and "Edit Shared/a.md?" are questions, and a question is never
// permission. Someone who is refused is told what to write (agentRefusedNote).

// agentWriteRequest is what one message allows.
type agentWriteRequest struct {
	ok   bool
	verb string
	note string // the note it names, as written; "" = none, so only a new note
}

var (
	agentWriteVerbs = wordSet("create write edit update save append change")
	// The note has to be what the verb acts on. Any of these in between means
	// it is not: "update me on", "write a summary of", "change of plan in".
	agentNotTheObject = wordSet("and me us you him her them someone everyone on about of from for with in into to at as by what when where why who whom whose which how whether if that than because since before after")
	agentQuestionWord = wordSet("what when where why who whom whose which how whether is are was were am did does can could should would will shall may might has have had")
	agentNoteWords    = wordSet("note file document")
	agentArticles     = wordSet("a an the this that my our new")
	agentPolite       = wordSet("could can would will you i we i'd want need like to kindly just please maybe let's lets help me us to")

	agentQuotedNoteRE = regexp.MustCompile("[\"'`“‘]([^\"'`“”‘’\\n]+\\.(?i:md))[\"'`”’]")
	agentNoteLinkRE   = regexp.MustCompile(`\[[^\[\]\n]*\]\(([^()\s]+\.(?i:md))(?:#[^()\s]*)?\)`)
	agentClauseRE     = regexp.MustCompile(`[,.;:!\n]\s+|\s[-–—]+\s`)
)

func wordSet(words string) map[string]bool {
	set := map[string]bool{}
	for _, w := range strings.Fields(words) {
		set[w] = true
	}
	return set
}

// agentUserIntent drops what comes before the first word that matters: the
// agent's own @mention and a "please", in any order.
func agentUserIntent(question string) string {
	text := strings.TrimSpace(question)
	for {
		first, rest, _ := strings.Cut(strings.Replace(text, "\n", " ", 1), " ")
		if word := strings.ToLower(strings.TrimRight(first, ",:")); word != "please" && !(strings.HasPrefix(word, "@") && len(word) > 1) {
			return text
		}
		text = strings.TrimSpace(rest)
	}
}

// agentIsQuestion reports whether any part of the message asks something.
func agentIsQuestion(text string) bool {
	if strings.ContainsAny(text, "?？؟⁇⁈⁉;") {
		return true
	}
	// The first part starts with the verb, so it is not looked at here.
	for _, clause := range agentClauseRE.Split(text, -1)[1:] {
		word, _, _ := strings.Cut(strings.ToLower(strings.TrimSpace(clause)), " ")
		if agentQuestionWord[word] {
			return true
		}
	}
	return false
}

func agentRememberRequested(question string) bool {
	text := agentUserIntent(question)
	words := strings.Fields(strings.ToLower(text))
	if len(words) == 0 || words[0] != "remember" || agentIsQuestion(text) {
		return false
	}
	return len(words) == 1 || !agentQuestionWord[words[1]] // "remember when we ..."
}

func agentWriteRequested(question string) bool { return parseAgentWriteRequest(question).ok }

// agentNoteWordsOf splits a message into words, with a quoted or linked note
// as one word. notes maps such a word back to the note's path.
func agentNoteWordsOf(text string) (words []string, note func(string) string) {
	named := []string{}
	keep := func(p string) string {
		named = append(named, p)
		return " \x00" + string(rune('0'+len(named))) + " "
	}
	if len(text) > 4096 {
		text = strings.ToValidUTF8(text[:4096], "") // a request says what it wants at the start
	}
	text = strings.ReplaceAll(text, "\x00", " ")
	for _, re := range []*regexp.Regexp{agentNoteLinkRE, agentQuotedNoteRE} {
		text = re.ReplaceAllStringFunc(text, func(all string) string { return keep(re.FindStringSubmatch(all)[1]) })
	}
	return strings.Fields(text), func(word string) string {
		if rest, ok := strings.CutPrefix(word, "\x00"); ok {
			for i, p := range named {
				if rest == string(rune('0'+i+1)) {
					if strings.HasPrefix(p, "#") || strings.Contains(p, "%") {
						if decoded, err := url.PathUnescape(strings.TrimPrefix(p, "#")); err == nil {
							return decoded
						}
					}
					return p
				}
			}
			return ""
		}
		word = strings.Trim(word, "\"'`“”‘’()[]<>,;:!.?？؟")
		if agentNoteName(word) && len(word) > len(".md") {
			return strings.TrimPrefix(word, "#")
		}
		return ""
	}
}

func parseAgentWriteRequest(question string) agentWriteRequest {
	text := agentUserIntent(question)
	words, noteIn := agentNoteWordsOf(text)
	if len(words) == 0 || agentIsQuestion(text) {
		return agentWriteRequest{}
	}
	plain := func(i int) string {
		if i >= len(words) {
			return ""
		}
		return strings.Trim(strings.ToLower(words[i]), "\"'`“”‘’()[],;:!.")
	}
	request := agentWriteRequest{verb: strings.ToLower(words[0])}
	if !agentWriteVerbs[request.verb] {
		return agentWriteRequest{}
	}
	for i := 1; i < len(words) && i <= 8; i++ {
		word := plain(i)
		if p := noteIn(words[i]); p != "" {
			request.ok, request.note = true, p
			return request
		}
		if agentNoteWords[word] {
			request.ok = true
			// "the note a.md", "a note called a.md", "the note in a.md"
			next := i + 1
			if w := plain(next); w == "called" || w == "named" || w == "at" || w == "in" || w == "as" {
				next++
			}
			if next < len(words) && !strings.HasSuffix(words[i], ",") && !strings.HasSuffix(words[i], ".") {
				request.note = noteIn(words[next])
			}
			return request
		}
		if (request.verb == "save" || request.verb == "append") && (word == "to" || word == "in" || word == "into" || word == "as") {
			// "save this to a.md": the note has to come right after.
			next := i + 1
			for agentArticles[plain(next)] {
				next++
			}
			if next < len(words) && (noteIn(words[next]) != "" || agentNoteWords[plain(next)]) {
				continue
			}
			return agentWriteRequest{}
		}
		if agentNotTheObject[word] {
			return agentWriteRequest{}
		}
	}
	return agentWriteRequest{}
}

// agentLooksLikeEdit reports whether a person probably wanted a note changed,
// for a message that did not pass the rule. It only decides who gets the
// explanation, never who may write. note is the one to name in it.
func agentLooksLikeEdit(question string) (note string, yes bool) {
	words, noteIn := agentNoteWordsOf(agentUserIntent(question))
	mentioned := false
	for i, w := range words {
		if p := noteIn(w); p != "" && note == "" {
			note = p
		}
		mentioned = mentioned || i < 16 && agentNoteWords[strings.Trim(strings.ToLower(w), ",.;:!?\"'")]
	}
	for i, w := range words {
		word := strings.Trim(strings.ToLower(w), ",.;:!?")
		if agentWriteVerbs[word] {
			next := ""
			if i+1 < len(words) {
				next = strings.Trim(strings.ToLower(words[i+1]), ",.;:!?")
			}
			return note, (note != "" || mentioned) && !agentNotTheObject[next]
		}
		if !agentPolite[word] {
			break
		}
	}
	return note, false
}

func agentLooksLikeRemember(question string) bool {
	for _, w := range strings.Fields(strings.ToLower(agentUserIntent(question))) {
		word := strings.Trim(w, ",.;:!?")
		if word == "remember" {
			return true
		}
		if !agentPolite[word] || word == "i" || word == "we" {
			return false // "I remember" is not a request
		}
	}
	return false
}

// errAgentWriteNotAsked refuses a change nobody asked for. The whole answer is
// refused with it: the proposal came from somewhere else, such as a note.
var errAgentWriteNotAsked = errors.New("a note write was not authorized")

// agentRefusedNote is the line above an answer whose change was not made.
func agentRefusedNote(why, p string, verb string) string {
	if p == "" || strings.ContainsAny(p, "`\n") {
		p = "Folder/note.md"
		if verb == "create" {
			p = "Folder/new note.md"
		}
	}
	if strings.ContainsRune(p, ' ') {
		p = `"` + p + `"`
	}
	text := "I did not change anything. "
	if why != "" {
		text += why + " "
	}
	return text + "To have me " + verb + " a note, start your message with: `" + verb + " " + p + "`, then say what should be in it."
}

// Why a change can not be made, whatever the words. These follow "I did not
// change anything." in a reply, and "it did not change anything." in a failure
// message. None of them may suggest other wording.
const (
	agentBlockedNotPerson = "Only a message that you post yourself in the mdnest web app can ask for a change. This one came from the CLI, an API token or another session."
	agentBlockedManual    = "This agent runs in Manual mode, so it can only create new notes."
	agentBlockedOutside   = "That note is outside this agent's knowledge folders. Someone who manages agents can change them in the Agent Den."
	agentBlockedAccess    = "You do not have write access there. Ask an admin of this workspace for it."
	agentBlockedSpecial   = "That is a chat or an HTML page, and an agent can only change ordinary notes."
	agentBlockedLong      = "That note is too long for an agent to edit."
	agentBlockedMemory    = "Only someone who can write all of this agent's knowledge folders can add to its memory. Ask an admin of this workspace for access."
	agentBlockedNotAsked  = "The message did not ask it to change a note, but its reply tried to, so the reply was not used. Mention the agent again."
)

// agentWriteBlocked returns why the person can not have p changed or created,
// or "". With no p it looks at the knowledge folders as a whole.
func (h *AgentsHandler) agentWriteBlocked(caller *http.Request, j *agentCall, p string) string {
	if !j.chain.human {
		return agentBlockedNotPerson
	}
	roots, err := agentKnowledgeFolders(j.agent.Knowledge)
	if err != nil {
		return ""
	}
	if p == "" {
		for _, root := range roots {
			if agentCanWrite(caller, j.ns, root) {
				return ""
			}
		}
		return agentBlockedAccess
	}
	if agentFolderOf(p, roots) == "" || agentFolder(p) {
		return agentBlockedOutside
	}
	if !agentCanWrite(caller, j.ns, p) {
		return agentBlockedAccess
	}
	if IsPageHandlePath(p) {
		return agentBlockedSpecial
	}
	data, err := h.store.ReadFile(caller.Context(), j.ns, p)
	switch {
	case err != nil:
		return "" // a new note
	case IsChatNote(string(data)):
		return agentBlockedSpecial
	case j.agent.Mode == "manual":
		return agentBlockedManual
	case len(data) > agentContextBytes:
		return agentBlockedLong
	}
	return ""
}

// agentRefusedRequest is the line for a person whose message looks like an
// edit and got none: the reason when there is one they can not word away,
// else the wording that works.
func (h *AgentsHandler) agentRefusedRequest(caller *http.Request, j *agentCall, named string) string {
	p := ""
	if named != "" {
		p = h.agentNamedNote(caller, j.ns, named)
	}
	if why := h.agentWriteBlocked(caller, j, p); why != "" {
		return "I did not change anything. " + why
	}
	return agentRefusedNote("Your message was not a clear request to change a note.", named, "edit")
}

// agentMayTeach reports whether the person may add to the agent's memory. It
// goes into every later call, so they must be able to change everything the
// agent knows, or manage agents.
func agentMayTeach(caller *http.Request, j *agentCall) bool {
	roots, err := agentKnowledgeFolders(j.agent.Knowledge)
	if err != nil {
		return false
	}
	for _, root := range roots {
		if !agentCanWrite(caller, j.ns, root) {
			return agentAdmin(caller, j.ns)
		}
	}
	return true
}

// agentWriteAllowed compares a proposed change with what the person asked for.
// note is the line for the person when the change must not be made.
func (h *AgentsHandler) agentWriteAllowed(caller *http.Request, j *agentCall, write managedAgentWrite) (note string, err error) {
	if !agentCanWriteNote(j) {
		p, yes := agentLooksLikeEdit(j.question)
		if j.chain.human && j.chain.askedBy == "" && yes {
			return h.agentRefusedRequest(caller, j, p), nil
		}
		j.refused = agentBlockedNotAsked
		if asks := parseAgentWriteRequest(j.question).ok; !j.chain.human && (asks || yes) {
			j.refused = agentBlockedNotPerson
		}
		return "", errAgentWriteNotAsked
	}
	// After a hand-off both the person's message and the agent's apply.
	for _, request := range []agentWriteRequest{j.chain.humanWrite, parseAgentWriteRequest(j.question)} {
		if !request.ok {
			continue
		}
		if request.note != "" {
			if p := h.agentNamedNote(caller, j.ns, request.note); p != "" {
				if why := h.agentWriteBlocked(caller, j, p); why != "" {
					j.refused = why
					return "", errors.New("the named note can not be changed")
				}
			}
		}
		if write.Mode == "edit" && (request.note == "" || request.verb == "create") {
			return agentRefusedNote("You asked for a new note, and I may only change a note that is already there when you name it.", request.note, "edit"), nil
		}
		if request.note == "" {
			continue
		}
		matches := false
		if write.Mode == "create" {
			// Not there yet, so there is nothing to look up.
			want := strings.TrimPrefix(strings.TrimPrefix(request.note, "/"), j.ns+"/")
			matches = strings.EqualFold(write.Path, want) || strings.HasSuffix(strings.ToLower(write.Path), "/"+strings.ToLower(want))
		} else {
			matches = h.agentNamedNote(caller, j.ns, request.note) == write.Path
		}
		if !matches {
			verb := "edit"
			if write.Mode == "create" {
				verb = "create"
			}
			return agentRefusedNote("You named one note, and the change I prepared was for a different one, or more than one note has that name.", request.note, verb), nil
		}
	}
	if why := h.agentWriteBlocked(caller, j, write.Path); why != "" {
		j.refused = why
		return "", errors.New("the proposed note can not be changed")
	}
	return "", nil
}
