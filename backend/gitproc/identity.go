package gitproc

import (
	"context"
	"os"
	"strings"
)

// CommitEnv is the environment for a git command in dir that may write a
// commit. git refuses to commit when GIT_AUTHOR_NAME is set to nothing, which
// is what the generated .env does when nobody chose a name, whatever the
// repository's own config says. So every part that is empty is filled in: from
// the environment, else from the repository's config, else from name and email.
func CommitEnv(ctx context.Context, dir, name, email string) []string {
	pick := func(key, configKey, fallback string) string {
		if v := strings.TrimSpace(os.Getenv(key)); v != "" {
			return v
		}
		cmd := Command(ctx, "config", "--get", configKey)
		cmd.Dir = dir
		if out, err := cmd.Output(); err == nil {
			if v := strings.TrimSpace(string(out)); v != "" {
				return v
			}
		}
		return fallback
	}
	name = pick("GIT_AUTHOR_NAME", "user.name", name)
	email = pick("GIT_AUTHOR_EMAIL", "user.email", email)
	committer, committerEmail := name, email
	if v := strings.TrimSpace(os.Getenv("GIT_COMMITTER_NAME")); v != "" {
		committer = v
	}
	if v := strings.TrimSpace(os.Getenv("GIT_COMMITTER_EMAIL")); v != "" {
		committerEmail = v
	}
	// The last value of a repeated key wins.
	return append(os.Environ(),
		"GIT_AUTHOR_NAME="+name, "GIT_AUTHOR_EMAIL="+email,
		"GIT_COMMITTER_NAME="+committer, "GIT_COMMITTER_EMAIL="+committerEmail)
}
