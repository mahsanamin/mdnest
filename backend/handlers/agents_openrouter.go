package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/mdnest/mdnest/backend/storage"
)

// Provider configuration is install-owned. Nothing accepts a provider key from
// an HTTP request or an agent definition, and no key is written to a note.
type AgentsOpenRouterConfig struct {
	Key        string
	BaseURL    string
	Models     []string
	Timeout    time.Duration
	MaxTokens  int
	DailyLimit int
	UsageDir   string
}
type agentOpenRouter struct {
	config      AgentsOpenRouterConfig
	client      *http.Client
	models      map[string]bool
	mu          sync.Mutex
	day         string
	counts      map[string]int
	usageFile   string
	unavailable string
	now         func() time.Time
}

func (h *AgentsHandler) SetOpenRouter(cfg AgentsOpenRouterConfig) {
	if strings.TrimSpace(cfg.Key) == "" {
		return
	}
	cfg.Key = strings.TrimSpace(cfg.Key)
	cfg.BaseURL = strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	if cfg.BaseURL == "" {
		cfg.BaseURL = "https://openrouter.ai/api/v1"
	}
	if cfg.Timeout <= 0 {
		cfg.Timeout = 60 * time.Second
	}
	if cfg.MaxTokens <= 0 {
		cfg.MaxTokens = 2000
	}
	if cfg.DailyLimit <= 0 {
		cfg.DailyLimit = 200
	}
	provider := &agentOpenRouter{config: cfg, models: map[string]bool{}, counts: map[string]int{}, now: time.Now}
	for _, model := range cfg.Models {
		if model = strings.TrimSpace(model); model != "" {
			provider.models[model] = true
		}
	}
	parsed, err := url.Parse(cfg.BaseURL)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		provider.unavailable = "the provider base URL is invalid"
	} else if parsed.Scheme == "http" && !agentLoopbackHost(parsed.Hostname()) {
		// The key is sent on every call; plain HTTP is only for a local proxy.
		provider.unavailable = "the provider base URL must use https (http is allowed only for localhost)"
	}
	provider.client = &http.Client{Timeout: cfg.Timeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	if cfg.UsageDir != "" {
		provider.usageFile = filepath.Join(cfg.UsageDir, "agents-usage.json")
		if data, err := os.ReadFile(provider.usageFile); err == nil {
			var saved struct {
				Day    string         `json:"day"`
				Counts map[string]int `json:"counts"`
			}
			if json.Unmarshal(data, &saved) != nil || saved.Counts == nil {
				provider.unavailable = "the usage counter could not be read"
			} else {
				provider.day = saved.Day
				provider.counts = saved.Counts
			}
		} else if !os.IsNotExist(err) {
			provider.unavailable = "the usage counter could not be read"
		}
	}
	h.openrouter = provider
}
func (p *agentOpenRouter) reserve(ns string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	day := p.now().UTC().Format("2006-01-02")
	if p.day != day {
		p.day = day
		p.counts = map[string]int{}
	}
	if p.counts[ns] >= p.config.DailyLimit {
		return errors.New("the namespace reached its daily provider limit. It starts again at midnight UTC.")
	}
	p.counts[ns]++
	if p.usageFile != "" {
		if err := os.MkdirAll(filepath.Dir(p.usageFile), 0700); err != nil {
			p.counts[ns]--
			return errors.New("the usage counter is unavailable" + agentFixServer)
		}
		data, _ := json.Marshal(struct {
			Day    string         `json:"day"`
			Counts map[string]int `json:"counts"`
		}{p.day, p.counts})
		file, err := os.CreateTemp(filepath.Dir(p.usageFile), ".agents-usage-*")
		if err != nil {
			p.counts[ns]--
			return errors.New("the usage counter is unavailable" + agentFixServer)
		}
		tmp := file.Name()
		defer os.Remove(tmp)
		if err = file.Chmod(0600); err == nil {
			_, err = file.Write(data)
		}
		if closeErr := file.Close(); err == nil {
			err = closeErr
		}
		if err == nil {
			err = os.Rename(tmp, p.usageFile)
		}
		if err != nil {
			p.counts[ns]--
			return errors.New("the usage counter is unavailable" + agentFixServer)
		}
	}
	return nil
}
func (h *AgentsHandler) openRouterRunnable(a Agent) Agent {
	a.Runnable = false
	p := h.openrouter
	switch {
	case p == nil:
		a.WhyNot = agentNoOpenRouter
	case p.unavailable != "":
		a.WhyNot = p.unavailable + agentFixServer
	case !p.models[a.Model]:
		a.WhyNot = "its model " + agentModelText(a.Model) + " is not on this server's list. An admin can pick another in the Agent Den."
	case h.chat == nil:
		a.WhyNot = agentNoChat
	default:
		a.Runnable = true
		a.WhyNot = ""
	}
	if !agentHandleRE.MatchString(a.Handle) {
		a.Runnable = false
		a.WhyNot = agentBadHandle
	}
	if _, err := agentKnowledgeFolders(a.Knowledge); err != nil {
		a.Runnable = false
		a.WhyNot = err.Error() + agentFixInDen
	}
	return a
}
func (h *AgentsHandler) startOpenRouter(ns, handle string) {
	rt := h.runtime
	rt.mu.Lock()
	var selected *agentCall
	for _, other := range rt.jobs {
		if other.ns == ns && strings.EqualFold(other.Handle, handle) && (other.State == "running" || other.State == "finishing") {
			rt.mu.Unlock()
			return
		}
	}
	for _, id := range rt.order {
		job := rt.jobs[id]
		if job != nil && job.ns == ns && strings.EqualFold(job.Handle, handle) && job.agent.Mode == "openrouter" && job.State == "queued" {
			selected = job
			break
		}
	}
	if selected == nil {
		rt.mu.Unlock()
		return
	}
	selected.State = "running"
	selected.started = rt.now()
	job := *selected
	rt.mu.Unlock()
	go h.runOpenRouter(job)
}
func (h *AgentsHandler) runOpenRouter(job agentCall) {
	defer h.startOpenRouter(job.ns, job.Handle)
	p := h.openrouter
	if p == nil {
		h.fail(job.ID, "the provider is unavailable"+agentFixServer)
		return
	}
	if err := p.reserve(job.ns); err != nil {
		h.fail(job.ID, err.Error())
		return
	}
	var answer string
	err := h.asCaller(&job, func(caller *http.Request) error {
		a, ok := h.find(caller, job.ns, job.Handle)
		if !ok || a.Mode != "openrouter" || !sameAgentPolicy(a, job.agent) || (!a.Runnable && !a.blocked) {
			return errors.New("the agent definition changed" + agentAskAgain)
		}
		supplied, err := h.buildContext(caller, caller, &job, a)
		if err != nil {
			return errors.New("its notes could not be read" + agentAskAgain)
		}
		h.rememberReadVersions(&job, supplied)
		messages := []agentProviderMessage{{"system", supplied.Instruction + agentNeedFilesInstruction + "\nAgent prompt:\n" + supplied.Prompt}, {"user", agentProviderContext(supplied)}}
		answer, err = p.ask(caller.Context(), a.Model, messages)
		if err != nil {
			return err
		}
		wanted, asked := agentNeededFiles(answer)
		if !asked {
			return nil
		}
		// One more pass, counted like the first. Only names this call already
		// listed are read, through the same caller check.
		if err := p.reserve(job.ns); err != nil {
			return err
		}
		extra, err := h.neededNotes(caller, &job, a, supplied, wanted)
		if err != nil {
			return errors.New("its notes could not be read" + agentAskAgain)
		}
		messages = append(messages, agentProviderMessage{"assistant", answer}, agentProviderMessage{"user", extra})
		answer, err = p.ask(caller.Context(), a.Model, messages)
		if err != nil {
			return err
		}
		if _, asked := agentNeededFiles(answer); asked {
			return errors.New("the model asked for more notes instead of answering. Name the note you mean, or mention the agent again.")
		}
		return nil
	})
	if err != nil {
		var refused agentRefused
		if errors.As(err, &refused) {
			h.runtime.refuse(job.ns, job.agent, err.Error())
		}
		h.fail(job.ID, err.Error())
		return
	}
	h.runtime.mu.Lock()
	current := h.runtime.jobs[job.ID]
	if current == nil || current.State != "running" {
		h.runtime.mu.Unlock()
		return
	}
	current.State = "finishing"
	h.runtime.mu.Unlock()
	testAnswer := ""
	err = h.asCaller(&job, func(caller *http.Request) error {
		a, ok := h.find(caller, job.ns, job.Handle)
		if !ok || a.Mode != "openrouter" || !sameAgentPolicy(a, job.agent) {
			return errors.New("the agent definition changed before the reply")
		}
		managed, err := h.applyManagedAnswer(caller, &job, fixEscapedNewlines(answer))
		if err != nil {
			return err
		}
		if job.test {
			testAnswer = managed
			h.runtime.recordAnswer(job.ns, job.Handle)
			return nil
		}
		doc, status, _ := h.chat.appendStructuredMessage(caller, job.ns, job.path, job.Handle, runnerLabel(caller), managed, chatPostOptions{agentWrite: true, ReplyTo: job.MessageID, Meta: map[string]any{"globalAgent": job.Handle, "agentCall": job.ID, "agentMode": "openrouter"}})
		if status != 0 {
			return errors.New("the reply was refused")
		}
		h.runtime.recordAnswer(job.ns, job.Handle)
		h.dispatchHandOff(caller, &job, postedMessage(doc))
		return nil
	})
	if err != nil {
		h.fail(job.ID, job.replyRefused(job.ns))
		return
	}
	h.runtime.mu.Lock()
	current.answer = testAnswer
	current.State = "completed"
	current.finished = h.runtime.now()
	current.headers = nil
	current.versions = nil
	current.question = ""
	current.agent = Agent{}
	h.runtime.mu.Unlock()
}

type agentProviderMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

// ask sends one request and returns the text of the reply.
func (p *agentOpenRouter) ask(parent context.Context, model string, messages []agentProviderMessage) (string, error) {
	payload, err := json.Marshal(map[string]any{"model": model, "max_tokens": p.config.MaxTokens, "messages": messages})
	if err != nil {
		return "", errors.New("the question could not be prepared" + agentAskAgain)
	}
	ctx, cancel := context.WithTimeout(parent, p.config.Timeout)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, p.config.BaseURL+"/chat/completions", bytes.NewReader(payload))
	if err != nil {
		return "", errors.New("the provider request is invalid" + agentFixServer)
	}
	request.Header.Set("Authorization", "Bearer "+p.config.Key)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("User-Agent", "notes-agent")
	res, err := p.client.Do(request)
	if err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return "", errors.New("the provider timed out" + agentAskAgain)
		}
		return "", errors.New("the provider could not be reached" + agentAskAgain)
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusUnauthorized:
		return "", agentRefused("the provider refused this server's key. The person who runs the server needs to fix it, then an admin can press Test in the Agent Den.")
	case http.StatusNotFound:
		return "", agentRefused("the provider does not know the model " + agentModelText(model) + ". An admin can pick another in the Agent Den.")
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return "", errors.New("the provider refused the request. The person who runs the server can check its key and model list.")
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil {
		return "", errors.New("the provider response could not be read" + agentAskAgain)
	}
	var reply struct {
		Choices []struct {
			FinishReason string `json:"finish_reason"`
			Message      struct {
				Content   string            `json:"content"`
				ToolCalls []json.RawMessage `json:"tool_calls"`
			} `json:"message"`
		} `json:"choices"`
	}
	if json.Unmarshal(body, &reply) == nil && len(reply.Choices) == 1 && reply.Choices[0].FinishReason == "length" {
		log.Printf("agents: a provider reply was cut at the %d token limit (AGENTS_OPENROUTER_MAX_TOKENS)", p.config.MaxTokens)
		// Reasoning models can use the whole limit before they write a word.
		if strings.TrimSpace(reply.Choices[0].Message.Content) == "" {
			return "", errors.New("the model reached its output limit before it answered. Ask for a shorter answer.")
		}
	}
	if len(reply.Choices) != 1 || strings.TrimSpace(reply.Choices[0].Message.Content) == "" || len(reply.Choices[0].Message.ToolCalls) > 0 {
		return "", errors.New("the provider returned no answer" + agentAskAgain)
	}
	if len(reply.Choices[0].Message.Content) > agentAnswerLimit {
		return "", errors.New("the provider answer was too long. Ask for a shorter answer.")
	}
	return reply.Choices[0].Message.Content, nil
}

// The provider has no tools, so it may ask for notes by name once.
const agentNeedFilesInstruction = " The files list is names only: you have not read those notes, so never say you searched them. Before you say the answer is not in the notes, look at those names. If any could hold the answer, or a note you need is cut, reply instead with only {\"needFiles\":[\"path\"]}, at most 4 paths exactly as listed. You can do this once; then you must answer."

func agentNeededFiles(answer string) ([]string, bool) {
	text := strings.TrimSpace(answer)
	if strings.HasPrefix(text, "```") && strings.HasSuffix(text, "```") {
		text = strings.TrimSpace(strings.TrimPrefix(strings.Trim(text, "`"), "json"))
	}
	var fields struct {
		NeedFiles []string `json:"needFiles"`
		Answer    string   `json:"answer"`
	}
	if json.Unmarshal([]byte(text), &fields) != nil || len(fields.NeedFiles) == 0 || strings.TrimSpace(fields.Answer) != "" {
		return nil, false
	}
	return fields.NeedFiles, true
}

func (h *AgentsHandler) neededNotes(caller *http.Request, j *agentCall, a Agent, supplied agentContext, wanted []string) (string, error) {
	roots, err := agentKnowledgeFolders(a.Knowledge)
	if err != nil {
		return "", err
	}
	listed := map[string]bool{}
	for _, p := range supplied.Files {
		listed[p] = true
	}
	scope, terms := agentScope(h.store, caller, caller, j.ns, roots), agentTerms(j.question, nil)
	notes, missing, remaining := []agentContextNote{}, []string{}, agentContextBytes
	for _, p := range wanted {
		if len(notes) >= agentNeedFiles {
			break
		}
		content, err := "", error(storage.ErrNotExist)
		if listed[p] && remaining >= 512 {
			content, err = readAgentNote(caller.Context(), scope, j.ns, p, agentFolderNoteBytes)
		}
		if err != nil {
			missing = append(missing, p)
			continue
		}
		delete(listed, p)
		note := agentSuppliedNote(p, content, time.Time{}, terms, min(agentNeedFileBytes, remaining))
		remaining -= len(note.Content)
		notes = append(notes, note)
	}
	versions := map[string]string{}
	for p, version := range j.versions {
		versions[p] = version
	}
	for _, note := range notes {
		if note.ETag != "" {
			versions[note.Path] = note.ETag
		}
	}
	h.setReadVersions(j, versions)
	data, err := json.Marshal(map[string]any{"requestedNotes": notes, "unavailable": missing, "next": "Answer the question now, in the form the instructions ask for. No more notes can be requested."})
	return string(data), err
}
func agentProviderContext(supplied agentContext) string {
	data, _ := json.Marshal(map[string]any{"canWrite": supplied.CanWrite, "knowledgeFolders": supplied.KnowledgeFolders, "memory": supplied.Memory, "question": supplied.Question, "chatPath": supplied.ChatPath, "messages": supplied.Messages, "knowledge": supplied.Knowledge, "recent": supplied.Recent, "files": supplied.Files})
	return string(data)
}

func agentLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
