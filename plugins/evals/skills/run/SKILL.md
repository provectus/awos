---
name: run
description: >-
  Run one eval case from context/evals: regenerate the spec from the tree
  before it was written, with or without a context fix, grade each generated
  document blind against the case's question, and score the pass rate. A case
  that fails before the context fix and passes after it shows the fix closes
  the gap. Use after /evals:triage, when a context file, rule or source was
  changed to prevent a known bug, or to see the state of all cases.
argument-hint: '[<case id>] [calibrate|before|after|results] [--runs <n>] [--with <path>]...'
---

# Eval Run

You check whether a context fix closes a known gap. The spec is generated again from the tree as it was before the spec existed; a blind grader answers the case's question about each generated document; a script counts. You never judge a document yourself, and you never edit a generated document or a context file.

The eval ends at the generated document. This skill does not run `/awos:implement`, `/awos:verify` or `/better:implement`: when the gap is in the spec, the spec is where it is measured.

## Inputs

- **Script:** `${CLAUDE_PLUGIN_ROOT}/scripts/evals.mjs` (bundled with this plugin; needs `node` and `git` on PATH, no dependencies).
- **Cases:** `context/evals/cases/<id>/case.json`, written by `/evals:triage`.
- **Arguments:** `$ARGUMENTS`. A case id, a mode, `--runs <n>` (default 3), and for the `after` mode one `--with <path>` per file or directory of the context fix.

## Step 1: Preflight and mode

Run `command -v node`; if it is missing, say so and stop. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/evals.mjs" list`. With no cases, point the user to `/evals:triage` and stop.

For the `results` mode, show the table and stop. When the case id or the mode is missing, ask with `AskUserQuestion`: the case (up to four ids as options; the user can type another), and the mode:

1. **Calibrate the question** — check it on the spec before and after the fix; do this first for a new case.
2. **Run before the context fix** — the case must fail here.
3. **Run after the context fix** — the case should pass here.
4. **Show the results.**

Read the case's `case.json`. An `infrastructure` case is recorded only: say so and stop.

## Step 2: Calibrate (mode `calibrate`)

```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/evals.mjs" answer --case <id> --out <scratchpad>/<id>
```

The script writes the spec as it was before the fix and as the fix left it. Grade both files as in Step 5, then:

```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/evals.mjs" score --case <id> --expect fail <before file>
node "${CLAUDE_PLUGIN_ROOT}/scripts/evals.mjs" score --case <id> --expect pass <after file>
```

The question is calibrated when the first fails and the second passes. A pass on the spec before the fix means the question is too loose: the old spec already satisfies it. A fail on the spec after the fix means the question asks for something even the repaired spec does not state. In either case propose a new wording, say which of the two results it changes, and ask with `AskUserQuestion`: **Use the new wording** (you change the `question` field of `case.json`, that field only, and calibrate again), **Keep the current wording**, **Stop**.

When the script says the case has no answer key, the fix did not change the spec and the question cannot be calibrated. Say so and go on; the before runs are then the only check that the question can fail.

## Step 3: Set up the trees (modes `before` and `after`)

One tree per run, outside the repository, named `../<repository name>-evals/<case id>/<mode>-<n>`:

```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/evals.mjs" setup --case <id> --dir <tree> [--with <path>]...
```

The tree is the base commit with no git history, so a run cannot read the fix or the spec version it has to write. A spec that was delivered in increments is in the tree in its earlier version; a technical case has the functional spec and no technical spec. For `before`, pass no `--with`. For `after`, pass each path of the context fix; the script copies them from the working tree and removes every line that names the bug's ticket. When the mode is `after` and no `--with` was given, ask the user in prose which files hold the context fix: there are no options to offer, and a tree without the fix is a second `before` run.

The script prints the prompt file and the command for each tree. Three runs per side is the minimum that tells a fix that works from a lucky run; do not go below the user's `--runs`.

## Step 4: Generate

Each run is the case's own command (`/awos:spec <original request>` or `/awos:tech <spec>`) in its tree, unattended. A spec run can take up to an hour. Ask with `AskUserQuestion`:

1. **Print the commands** — the user runs them in their own terminals and comes back with `/evals:run <id> <mode>`; you then continue from Step 5 with the trees that exist.
2. **Run them here, headless** — you start every tree's command in the background, with permission prompts off inside the throwaway trees.

For the second option, start one background `Bash` call per tree, all in one message: the command `setup` printed, with `--dangerously-skip-permissions` added and its output redirected to `<tree>.log`. The flag is why this option needs the user's explicit choice. You are notified when each run exits; until then there is nothing to poll.

Two conditions make a before and an after run comparable; state them with the commands:

- **The same model.** Add the same `--model <id>` to every command of the case.
- **No live tracker.** The printed command carries `--strict-mcp-config`, which keeps MCP servers out of the run: with the tracker connected, a research lane can read the bug's own ticket. Drop the flag only when the context fix under test is itself a new source, and then read the run's `research-notes.md` for the ticket before you trust a pass.

## Step 5: Grade

For each tree whose run has finished:

```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/evals.mjs" generated --case <id> --dir <tree>
```

It prints the document the run wrote, the question, and a `LEAK:` line when the run's output names the bug's ticket. A leaked run and a run that wrote no document are not graded; the script reports them in Step 6.

Dispatch one grader per document, all in a single message as parallel `Agent` calls with `subagent_type` `evals:grader`. The whole prompt of each call is two lines:

```
<docPath>[absolute path of the document]</docPath>
<question>[the case's question, verbatim]</question>
```

**The grader gets the document path and the question, and nothing else.** Not the case id, the lesson, the mode, the fix, or which answer would be good news: a grader that knows what is hoped for stops being evidence. For a calibration file the document is the file from Step 2.

Write each grader's JSON reply, unchanged, to `<tree>.verdict.json` (for a calibration file, `<file>.verdict.json`). When a reply is not one JSON object with a boolean `pass`, dispatch that grader once more; a second malformed reply stays ungraded.

## Step 6: Score

```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/evals.mjs" score --case <id> --expect fail --record before <tree>...
node "${CLAUDE_PLUGIN_ROOT}/scripts/evals.mjs" score --case <id> --expect pass --record after <tree>...
```

The script counts a pass only when the grader's quote is found in the document, leaves leaked and ungraded runs out of the rate, and records the rate next to the case. Show its table as it is.

## Step 7: Report

Lead with the rate and what it establishes, in one or two lines:

- **Before, every run fails:** the case discriminates. It is ready for a context fix.
- **Before, some run passes:** the gap closes without any fix some of the time, so a pass after the fix would prove nothing. The question is too loose or the original request already implies the answer; tighten the question (calibrate again) or drop the case.
- **After, every run passes, and before every run failed:** the context fix closes this gap. Say how many runs stand behind that.
- **After, mixed or failing:** give the rate. The context fix does not reach the spec reliably: it is not read at the step that writes this part, or it is too general to apply.
- **A leak or a missing document:** that run says nothing. Name the tree and offer to run it again.

A pass on one case does not show the context fix is harmless: a rule can also bloat every other spec. When the project has control cases, name the ones this fix has not been run against. Then give the command that removes the trees (`rm -rf <the case's tree directory>`) for the user to run when they have read what they need, and the `/evals:run results` command for the table of all cases.
