package handlers

import (
	"regexp"
	"sort"
	"strings"
)

// Why an agent could not answer. Each text is posted in the chat after
// "<handle> could not answer: " and shown in the Agent Den and by `mdnest
// agent list`. Rules: one line, and it ends with what someone can do about it.
const (
	agentFixInDen     = ". An admin can fix this in the Agent Den."
	agentFixServer    = ". The person who runs the server needs to fix this."
	agentAskAgain     = ". Mention the agent again."
	agentNoRunner     = "no runner is connected. Someone with admin access needs to run `mdnest agent serve`."
	agentNoOpenRouter = "OpenRouter is not set up on this server. The person who runs the server can set it up."
	agentNoChat       = "chat is turned off. The person who runs the server can turn it on."
	agentBadHandle    = "its handle is not valid. An admin can change it in the Agent Den."
	agentReplyRefused = "its reply was refused, because access, the agent's settings or a note changed in the meantime. Mention the agent again."
)

// claudeAliases are the short model names Claude Code takes. The Agent Den
// offers sonnet, opus and haiku; the others can be typed.
var claudeAliases = map[string]bool{"default": true, "best": true, "fable": true, "opus": true, "sonnet": true, "haiku": true, "opusplan": true}

var claudeModelRE = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:@/\[\]-]{0,99}$`)

// claudeModelProblem says why an agent's Login model can not work, or "". A
// gateway can use any plain name, so only two things are refused: characters
// no model name has, and the agent's own name typed into the wrong field.
// Everything else is left to the CLI, and a refusal is remembered.
// agents.js claudeModelProblem is the same rule for the editor.
func claudeModelProblem(a Agent) string {
	model := strings.TrimSpace(a.Model)
	switch {
	case model == "" || claudeAliases[strings.TrimSuffix(strings.ToLower(model), "[1m]")]:
		return ""
	case strings.EqualFold(model, a.Handle) || strings.EqualFold(model, strings.TrimSpace(a.Title)):
		return "that is the agent's name, not a model"
	case !claudeModelRE.MatchString(model):
		return "a model name has only letters, digits and . _ : / -, up to 100 characters"
	}
	return ""
}

// agentBadModel is the reason for a model that can not work or was refused.
func agentBadModel(a Agent) string {
	if strings.TrimSpace(a.Model) == "" {
		return "the runner's default model is not one Claude knows. Whoever runs `mdnest agent serve` needs to check its Claude settings."
	}
	return "its model " + agentModelText(a.Model) + " is not one Claude knows. An admin can change it in the Agent Den."
}

// agentModelText quotes a model name for a message: one short line, whatever
// the definition holds.
func agentModelText(model string) string {
	model = strings.Join(strings.Fields(terminalSafe(model)), " ")
	if runes := []rune(model); len(runes) > 60 {
		model = string(runes[:60]) + "..."
	}
	return `"` + model + `"`
}

// openRouterModels is the install's allowlist, sorted, for the editor.
func (h *AgentsHandler) openRouterModels() []string {
	models := []string{}
	if h.openrouter != nil {
		for model := range h.openrouter.models {
			models = append(models, model)
		}
	}
	sort.Strings(models)
	return models
}
