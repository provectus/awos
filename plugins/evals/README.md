# evals

Turns a project's own post-release bugs into evals of its specs. A spec can miss an acceptance criterion; the bug is found after release and the code is fixed, but the context that produced the spec stays the same, so the next spec can repeat the bug. This plugin finds those bugs in the git history, lets a person decide which of them are worth keeping, and then checks a context fix the only way that proves it: the spec is generated again from the tree as it was before the spec existed, and a blind grader says whether the gap is still there.

The eval ends at the generated document. It never runs `/awos:implement`, `/awos:verify` or `/better:implement`.

## Install

```
/plugin install evals@awos-marketplace
```

## Use

```
/evals:triage                      # find candidates, decide one at a time
/evals:triage <fix sha>            # triage one commit
/evals:run <case> calibrate        # check the question on the spec before and after the fix
/evals:run <case> before           # three runs without the context fix: the case must fail
/evals:run <case> after --with context/product/lessons.md
/evals:run results                 # all cases with their recorded rates
```

## Terms

- **Escape:** a bug found after merge that a spec should have prevented.
- **Candidate:** a fix commit that changed lines a spec's commit wrote. Most candidates are not escapes; triage decides.
- **Case:** one kept escape: `context/evals/cases/<id>/case.json`.
- **Base commit:** the commit before the version of the document that the buggy change was built from. That version is the last change of the document at or before the origin commit: usually the commit that first wrote it, and for a spec delivered in increments the amendment the increment came with. A run starts from the base commit's tree.
- **Context fix:** a change to a file the spec commands read: a source in `context/sources/sources.md`, a rule, a document.
- **Grader:** the `evals:grader` agent. It reads one document and answers one yes-or-no question.
- **Control case:** a spec with no known escape, kept to check that a context fix does not damage clean specs.

## How it works

1. **Find.** For every fix on the first-parent line of the default branch (a title or branch name that says fix, bugfix, hotfix or regression), the script blames the lines the fix changed, in the state before the fix, and gets the commits that wrote them. Each such origin commit is mapped to a spec in one of two ways. When the spec directory has a `run.md` (written by `/better:implement`), its `Committed:` lines are the exact list of the spec's commits, and nothing else links to that spec. Otherwise the origin commit links to the spec directories it changed, or to the one whose name holds its ticket key. A fix is a candidate when a linked origin wrote at least 20% of the repaired lines, is not test-only, and is at most 30 days older than the fix.
2. **Triage.** `/evals:triage` shows one candidate at a time: the bug, what the spec said before the fix, what the fix added to the spec. The user chooses a class. A **business** case lacked a criterion in the functional spec; a **technical** case lacked a fact in the technical spec; an **infrastructure** case is recorded and never run; everything else is dropped with a reason. A kept case gets one yes-or-no question about the regenerated document and, for a business case, the original request as the team received it.
3. **Calibrate.** When the fix also changed the spec, that change is the answer key. The grader must answer no on the spec before the fix and yes on the spec after it; otherwise the question is reworded.
4. **Run.** `setup` builds a standalone tree from the base commit: no git history, no implementation of the buggy change, and no spec, or for an amended spec its earlier version. For a technical case the functional spec is there, as it was when that version of the technical spec was written, and the technical spec is absent. `--with <path>` copies the context fix from the working tree and removes every line that names the bug's ticket. The case's command (`/awos:spec <original request>` or `/awos:tech <spec>`) runs in the tree with `AWOS_UNATTENDED` set.
5. **Grade and score.** The grader gets the generated document and the question, nothing else. `score` counts a pass only when the grader's quote is found in the document, leaves out a run whose output names the bug's ticket, and records the rate next to the case.

A case is useful when it fails in every run before the context fix. A context fix closes the gap when the case then passes in every run after it. Three runs a side is the minimum.

## The script

The skills run `scripts/evals.mjs` (Node, no dependencies, needs `git`). It can be run on its own:

```sh
node plugins/evals/scripts/evals.mjs find --repo /path/to/project --json candidates.json
node plugins/evals/scripts/evals.mjs card <fix sha>
node plugins/evals/scripts/evals.mjs keep --fix <sha> --class business --question "…" --input-file request.txt
node plugins/evals/scripts/evals.mjs drop --fix <sha> --reason "…"
node plugins/evals/scripts/evals.mjs setup --case <id> --dir ../project-evals/<id>/after-1 --with context/product/lessons.md
node plugins/evals/scripts/evals.mjs answer --case <id> --out /tmp/<id>
node plugins/evals/scripts/evals.mjs generated --case <id> --dir <tree>
node plugins/evals/scripts/evals.mjs score --case <id> --expect pass --record after <tree>...
node plugins/evals/scripts/evals.mjs list
```

`score` exits 1 when `--expect` is not met, so a kept set of cases can run in CI once the generation step is automated.

## What it writes

- `context/evals/cases/<id>/case.json` — the case: class, spec, fix and origin commits, base commit, command, input, question, lesson, answer-key paths, ticket keys to scrub.
- `context/evals/cases/<id>/results.json` — the last recorded rate before and after the context fix.
- `context/evals/dropped.json` — the dropped candidates with their reasons, so `find` does not offer them again.

Trees, prompt files, verdicts and logs live outside the repository, next to each tree.

## Limits

- A fix is found by its title or branch name. A fix titled without the word is missed.
- Only changed or deleted lines are blamed. A fix that only adds lines, which is what a missed case often looks like, has no origin and is not found.
- The precision of the links is not measured. The card exists so that a person reads each candidate before keeping it.
- The original request is not in git. For a business case the user pastes it; the plugin does not read the tracker.
- A tree has no history, but the run is not sandboxed: it can still read the original repository if it goes looking, and with MCP servers connected it can read the bug's ticket. `setup` prints the command with `--strict-mcp-config` for that reason, and `score` flags a run whose output names the ticket.
- A pass on one case does not show a context fix is harmless. Control cases are recorded and run like any case; nothing yet measures what a fix adds to a clean spec.
- Whether a model follows the two skills as written is checked by hand; the script is covered by `tests/evals-script.test.js`.

## Version

Independent of the other plugins. Moves as three files together: `.claude-plugin/plugin.json`, the marketplace entry, and the `EXPECTED_EVALS_PLUGIN_VERSION` pin in `tests/lint-prompts.test.js`.
