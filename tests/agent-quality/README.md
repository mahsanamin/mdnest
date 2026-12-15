# How well do workspace agents answer?

Two scripts that use a **real** AI model. They cost money, so they are not part
of `tests/check.sh` or CI. Both need Docker or a signed-in Claude CLI, and they
never touch your own notes: the sample folder is copied to a temporary place.

## run.mjs: score the answers

```bash
# Login mode, three runs of every question. Needs CLAUDE_CODE_OAUTH_TOKEN.
node tests/agent-quality/run.mjs --mode login --runs 3 --out before.json

# OpenRouter mode. The key stays in its file.
QUALITY_OPENROUTER_KEY_FILE=/path/to/key \
QUALITY_OPENROUTER_BASE_URL=https://openrouter.ai/api/v1 \
node tests/agent-quality/run.mjs --mode openrouter --model <model> --runs 2 --max-calls 60
```

It starts its own single-mode server with the notes in `sample/`, asks each
question in `questions.json` and prints how often the answer was right and how
often it linked the right note. To compare two versions, pass `--cli` (the
`mdnest` script to run) and `--image` (a backend image).

A question passes when the answer has every text in `all` and none of the texts
in `none`, and is not longer than `maxLength`. `before` holds messages that were
already in the chat, such as an old error. `absent` questions pass when the answer says the notes do not hold
it. Read the answers in the `--out` file before you trust a score: the check is
only a text match, and a model answers a little differently each time.

`--rescore before.json` grades saved answers again without calling a model.

`--max-calls` is the server's daily limit. One OpenRouter question can use two
calls, because the model may ask for more notes once. The run stops after three
failed calls in a row.

## lockdown.mjs: what can Claude reach?

```bash
CLAUDE_CODE_OAUTH_TOKEN=... node tests/agent-quality/lockdown.mjs
```

It runs the real CLI through the real runner, asks it to read, search and write
outside its folder, and checks what each tool call returned. Run it after a
change to the Claude arguments in `mdnest`, and when a new Claude CLI version
changes its tools or permissions. Set `CLAUDE_BIN` to test a given version.
