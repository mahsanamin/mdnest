package handlers

import (
	"net"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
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
		return errors.New("the namespace reached its daily provider limit")
	}
	p.counts[ns]++
	if p.usageFile != "" {
		if err := os.MkdirAll(filepath.Dir(p.usageFile), 0700); err != nil {
			p.counts[ns]--
			return errors.New("the usage counter is unavailable")
		}
		data, _ := json.Marshal(struct {
			Day    string         `json:"day"`
			Counts map[string]int `json:"counts"`
		}{p.day, p.counts})
		file, err := os.CreateTemp(filepath.Dir(p.usageFile), ".agents-usage-*")
		if err != nil {
			p.counts[ns]--
			return errors.New("the usage counter is unavailable")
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
			return errors.New("the usage counter is unavailable")
		}
	}
	return nil
}
func (h *AgentsHandler) openRouterRunnable(a Agent) Agent {
	a.Runnable = false
	p := h.openrouter
	switch {
	case p == nil:
		a.WhyNot = "OpenRouter is not configured"
	case p.unavailable != "":
		a.WhyNot = p.unavailable
	case !p.models[a.Model]:
		a.WhyNot = "the model is not in the provider allowlist"
	case h.chat == nil:
		a.WhyNot = "chat is disabled"
	default:
		a.Runnable = true
		a.WhyNot = ""
	}
	if !agentHandleRE.MatchString(a.Handle) {
		a.Runnable = false
		a.WhyNot = "invalid handle"
	}
	if _, ok := SafeRelPath(a.Knowledge); a.Knowledge != "" && !ok {
		a.Runnable = false
		a.WhyNot = "invalid knowledge folder"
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
		h.fail(job.ID, "the provider is unavailable")
		return
	}
	if err := p.reserve(job.ns); err != nil {
		h.fail(job.ID, err.Error())
		return
	}
	var answer string
	err := h.asCaller(&job, func(caller *http.Request) error {
		a, ok := h.find(caller, job.ns, job.Handle)
		if !ok || a.Mode != "openrouter" || !sameAgentPolicy(a, job.agent) || !a.Runnable {
			return errors.New("the agent definition changed")
		}
		supplied, err := h.buildContext(caller, caller, &job, a)
		if err != nil {
			return errors.New("the caller context is unavailable")
		}
		h.rememberReadVersions(&job, supplied)
		payload, err := json.Marshal(map[string]any{"model": a.Model, "max_tokens": p.config.MaxTokens, "messages": []map[string]string{{"role": "system", "content": supplied.Instruction + "\nAgent prompt:\n" + supplied.Prompt}, {"role": "user", "content": agentProviderContext(supplied)}}})
		if err != nil {
			return errors.New("the context could not be prepared")
		}
		ctx, cancel := context.WithTimeout(caller.Context(), p.config.Timeout)
		defer cancel()
		request, err := http.NewRequestWithContext(ctx, http.MethodPost, p.config.BaseURL+"/chat/completions", bytes.NewReader(payload))
		if err != nil {
			return errors.New("the provider request is invalid")
		}
		request.Header.Set("Authorization", "Bearer "+p.config.Key)
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("User-Agent", "notes-agent")
		res, err := p.client.Do(request)
		if err != nil {
			if errors.Is(ctx.Err(), context.DeadlineExceeded) {
				return errors.New("the provider timed out")
			}
			return errors.New("the provider request failed")
		}
		defer res.Body.Close()
		if res.StatusCode < 200 || res.StatusCode >= 300 {
			return errors.New("the provider refused the request")
		}
		body, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
		if err != nil {
			return errors.New("the provider response could not be read")
		}
		var reply struct {
			Choices []struct {
				Message struct {
					Content   string            `json:"content"`
					ToolCalls []json.RawMessage `json:"tool_calls"`
				} `json:"message"`
			} `json:"choices"`
		}
		if json.Unmarshal(body, &reply) != nil || len(reply.Choices) != 1 || strings.TrimSpace(reply.Choices[0].Message.Content) == "" || len(reply.Choices[0].Message.ToolCalls) > 0 {
			return errors.New("the provider returned no plain-text answer")
		}
		answer = reply.Choices[0].Message.Content
		if len(answer) > agentAnswerLimit {
			return errors.New("the provider answer was too long")
		}
		return nil
	})
	if err != nil {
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
	err = h.asCaller(&job, func(caller *http.Request) error {
		a, ok := h.find(caller, job.ns, job.Handle)
		if !ok || a.Mode != "openrouter" || !sameAgentPolicy(a, job.agent) {
			return errors.New("the agent definition changed before the reply")
		}
		managed, err := h.applyManagedAnswer(caller, &job, fixEscapedNewlines(answer))
		if err != nil {
			return err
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
		h.fail(job.ID, "access or the definition changed before the reply")
		return
	}
	h.runtime.mu.Lock()
	current.State = "completed"
	current.finished = h.runtime.now()
	current.headers = nil
	current.versions = nil
	current.question = ""
	current.agent = Agent{}
	h.runtime.mu.Unlock()
}
func agentProviderContext(supplied agentContext) string {
	data, _ := json.Marshal(map[string]any{"canWrite": supplied.CanWrite, "knowledgeFolder": supplied.KnowledgeFolder, "memory": supplied.Memory, "question": supplied.Question, "chatPath": supplied.ChatPath, "messages": supplied.Messages, "knowledge": supplied.Knowledge, "files": supplied.Files})
	return string(data)
}

func agentLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
