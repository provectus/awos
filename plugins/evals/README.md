# evals

Turns a project's own post-release bugs into rules for its next specs, and proves that each rule works. It runs unattended, as a scheduled job that ends in a pull request.

A spec can miss an acceptance criterion. The bug is found after release and the code is fixed, but the context that produced the spec stays the same, so the next spec can repeat the gap. This plugin finds those bugs in the git history and has a model propose, for each one, what the spec lacked and one general rule. It then generates the spec again from the tree as it was before the spec existed, once without the rule and once with it, and a blind grader says whether the gap is still there. A rule goes into `context/product/lessons.md`, which `/awos:spec` and `/awos:tech` read before they draft, only when every run without it misses the point and every run with it covers it. A person accepts the result by merging the pull request, or rejects it by closing it.

The eval ends at the generated document. It never runs `/awos:implement`, `/awos:verify` or `/better:implement`. Nothing in the regular AWOS flow asks about evals: the spec commands only read the lessons file when it exists.

## Where it fits in AWOS

```
/awos:spec → /awos:tech → /awos:tasks → /awos:implement → /awos:verify → release
     ▲                                                                      │
     │ reads context/product/lessons.md                                      ▼
     │                                                         a bug is fixed on main
     │                                                                      │
 merged pull request ◄── ci.mjs on a schedule: find → card → calibrate → runs → grade
```

Evals are off until a project turns them on: nothing runs without the workflow below and its switch, and the spec commands only read `lessons.md` when it exists.

| Who                                | Does                                         | Sees                                                                                                          |
| ---------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Whoever writes specs               | Runs `/awos:spec` and `/awos:tech` as usual. | A rule that applies to the feature shows up in the spec as a criterion or a `[NEEDS CLARIFICATION]` question. |
| Whoever owns spec quality (a lead) | Reviews the pull request the job opens.      | One row per candidate: the bug, the proposed class and rule, and the rates without and with the rule.         |

## Turn it on in a project

1. Copy [`workflow/awos-evals.yml`](workflow/awos-evals.yml) to `.github/workflows/awos-evals.yml` in the project.
2. Add one secret for the model: `ANTHROPIC_API_KEY` (an API key from the Anthropic Console, paid per token) or `CLAUDE_CODE_OAUTH_TOKEN` (run `claude setup-token`; the runs count against that Claude subscription). Add it with `gh secret set <name>` and type the value at the prompt, so it stays out of the shell history. For the original requests of business cases, add the variables `JIRA_BASE_URL` and `JIRA_EMAIL` and the secret `JIRA_API_TOKEN`.
3. Allow GitHub Actions to create pull requests: Settings > Actions > General > "Allow GitHub Actions to create and approve pull requests".
4. Commit the project's `.awos/` and `.claude/`. The job checks that the installed `/awos:spec` and `/awos:tech` read the lessons file, and stops before any model call when they do not.
5. Set the repository variable `AWOS_EVALS` to `on`. Any other value turns the schedule off; a manual run from the Actions tab runs either way.

The job runs on Mondays at 03:00 UTC. It skips a run while an evals pull request is open, because the decisions of that pull request are not on the default branch yet. It clones AWOS into a temporary directory (the variables `AWOS_EVALS_REPO` and `AWOS_EVALS_REF` pick the repository and its branch or tag, `provectus/awos` and `main` by default), checks the project out with its full history, runs `ci.mjs`, and opens a pull request with the label `awos-evals` when the run decided anything. When an evals pull request is closed without a merge, every later run reads it back and skips its fixes; the closed pull request is the record, so nothing is written for it. A pull request opened with the job's token starts no other workflow, so the project's required checks report on it only after someone pushes to it.

## Run it by hand

From a clone of AWOS:

```sh
node plugins/evals/scripts/ci.mjs --repo /path/to/project --max-cases 2
node plugins/evals/scripts/ci.mjs --repo /path/to/project --fix <sha> --inputs requests.json
node plugins/evals/scripts/ci.mjs --repo /path/to/project --case <id>
```

Needs `node`, `git` and the `claude` CLI on PATH, and a clone with its full history.

For each new candidate whose fix also changed the spec, the script does these steps:

1. A model reads the card and proposes a class, a question and a rule, or a drop (`scripts/ci-propose.md`).
2. The script takes the original request of a business case from `context/evals/inputs.json` in the project, from `--inputs`, or from Jira (`JIRA_BASE_URL`, `JIRA_API_TOKEN`, and `JIRA_EMAIL` for basic auth). From Jira it reads the description of the spec's own ticket and no comments. The inputs file is one JSON object: each key is a case id, a spec directory, a ticket key or a fix sha, and each value is the request as the person who asked for the feature wrote it. Without a request, the case is recorded with an empty input and is not run. Add its request to `context/evals/inputs.json` under the case id: the next run takes the case before new candidates and writes the request into it.
3. The script calibrates the question. When the question does not work, the model gets it back with the grader's answer and writes another one, once. The script then runs the spec command three times without the rule and three times with it. Both sides get the same `lessons.md`: with no rule on the first side and with this case's rule alone on the second.
4. The rule goes into `context/product/lessons.md` only when every run is counted, every run without the rule fails and every run with it passes. A run with no document, a leak or no grade leaves the rule unproven. When some runs without the rule cover the point and every counted run with it does, the row says "may help, a person decides": the job writes no rule, and the reviewer can add it to the file on the branch.
5. The script writes `report.md` (the pull-request body) and `summary.json` (outcomes and cost) in its work directory.

A step that fails ends its case as "not run" with the error; the job goes on to the next case and still writes the report. A candidate the script cannot keep (for example, a technical proposal for a spec with no technical spec) is recorded as dropped with the reason, so the next run does not pay for its card again. A project whose default branch has no `context/spec/` yet gets a short report and a green run, with no model call.

Options worth knowing: `--propose-only` stops after calibration and generates no spec; `--rejected <file>` skips the fixes of a closed evals pull request; `--runs`, `--model` and `--judge-model` set the runs per side, the model of the spec runs, and the model that reads cards and grades. `--help` lists the rest.

Cost, measured on HOPS: two business cases took 41 minutes and 21 USD. The 12 spec runs on Sonnet 5.5 cost 17.40 USD, grading 2.62 USD and the cards 1.10 USD on Opus 5.5.

### Example

A request asked for a switch that mutes notifications about a freelancer. The spec muted the notifications of every assignment; the team meant only the planned ones, not the committed ones, and a fix after release narrowed it. The model read the card as a business case and proposed the rule:

```
- A setting that mutes or hides messages about a record states which states of the record it covers, and checks that scope against the cases the requester actually described. (case: <id>)
```

Without the rule, 0 of 3 regenerated specs asked which assignments to mute; with it, 3 of 3 did. The only difference between the two sides was `context/product/lessons.md`.

## Terms

- **Escape:** a bug found after merge that a spec should have prevented.
- **Candidate:** a fix commit that changed lines a spec's commit wrote. Most candidates are not escapes.
- **Case:** one kept escape: `context/evals/cases/<id>/case.json`.
- **Base commit:** the commit before the version of the document that the buggy change was built from. That version is the last change of the document at or before the origin commit: usually the commit that first wrote it, and for a spec delivered in increments the amendment the increment came with. A run starts from the base commit's tree.
- **Context fix:** a change to a file the spec commands read. The usual one is a rule in `context/product/lessons.md`.
- **Lessons file:** `context/product/lessons.md`. One rule per line in two sections: `/awos:spec` reads "Functional spec" and `/awos:tech` reads "Technical spec". A rule the feature does not fall under adds nothing to the spec.
- **Grader:** the `evals:grader` agent. It reads one document and answers one yes-or-no question.

## How it works

1. **Find.** For every fix on the first-parent line of the default branch (a title or branch name that says fix, bugfix, hotfix or regression), the script blames the lines the fix changed, in the state before the fix, and gets the commits that wrote them. Each such origin commit is mapped to a spec in one of two ways. When the spec directory has a `run.md` (written by `/better:implement`), its `Committed:` lines are the exact list of the spec's commits, and nothing else links to that spec. Otherwise the origin commit links to the spec directories it changed, or to the one whose name holds its ticket key. A fix is a candidate when a linked origin wrote at least 20% of the repaired lines, is not test-only, and is at most 30 days older than the fix.
2. **Card.** A model reads the fix, what the spec said before it and what the fix added to the spec. It proposes a **business** case (the functional spec lacked a criterion), a **technical** case (the technical spec lacked a fact), an **infrastructure** case (recorded, never run) or a drop with a reason. A kept case gets one yes-or-no question about the regenerated document and one general rule.
3. **Calibrate.** The fix's change to the spec is the answer key. The grader must answer no on the spec before the fix and yes on the spec after it; otherwise the model writes one more question, and the case is not run when that one fails too.
4. **Run.** `setup` builds a standalone tree from the base commit: no git history, no implementation of the buggy change, and no spec, or for an amended spec its earlier version. For a technical case the functional spec is there, as it was when that version of the technical spec was written, and the technical spec is absent. The tree gets the AWOS installed in the working tree (`.awos/`, `.claude/commands/awos/`, `.claude/agents/awos/`) in place of the one the project had at the base commit. The case's command (`/awos:spec <original request>` or `/awos:tech <spec>`) runs in the tree with `AWOS_UNATTENDED` set and without the tools that schedule a wake-up, because a run waits for its own wake-up before it exits. In the job, the tree is a directory with a random name under `trees/` in the work directory, and the rule has no case id: a run sees neither the bug's ticket nor its side. The links `<id>/before-1` to `<id>/after-3` say which tree is which.
5. **Grade and score.** The grader gets a copy of the generated document under a random directory and the question, nothing else: no part of the path names the side. A `[NEEDS CLARIFICATION]` marker about the point counts as a yes when the question accepts an open question. `score` counts a pass only when the grader's quote is found in the document, leaves out a run whose output, or the name of a file or directory it wrote, names the bug's ticket, and records the rate next to the case.

## The script

`ci.mjs` drives `scripts/evals.mjs` (Node, no dependencies, needs `git`). Its verbs can be run on their own:

```sh
node plugins/evals/scripts/evals.mjs find --repo /path/to/project --json candidates.json
node plugins/evals/scripts/evals.mjs card <fix sha>
node plugins/evals/scripts/evals.mjs keep --fix <sha> --class business --question "…" --input-file request.txt
node plugins/evals/scripts/evals.mjs drop --fix <sha> --reason "…"
node plugins/evals/scripts/evals.mjs lesson --case <id>
node plugins/evals/scripts/evals.mjs setup --case <id> --dir ../project-evals/<id>/after-1 --with context/product/lessons.md
node plugins/evals/scripts/evals.mjs answer --case <id> --out /tmp/<id>
node plugins/evals/scripts/evals.mjs generated --case <id> --dir <tree>
node plugins/evals/scripts/evals.mjs score --case <id> --expect pass --record after <tree>...
node plugins/evals/scripts/evals.mjs list
```

`score` exits 1 when `--expect` is not met.

## What it writes

- `context/evals/cases/<id>/case.json` — the case: class, spec, fix and origin commits, base commit, command, input, question, lesson, answer-key paths, ticket keys to scrub.
- `context/evals/cases/<id>/results.json` — the last recorded rate before and after the context fix.
- `context/evals/dropped.json` — the dropped candidates with their reasons, so `find` does not offer them again.
- `context/product/lessons.md` — the rules, each with its case id. The file can also be edited by hand.

Trees, prompt files, verdicts, logs and the report live in the work directory, outside the repository.

## Limits

- A fix is found by its title or branch name. A fix titled without the word is missed. A bug fixed inside a working session, before any fix commit, is not found at all.
- Only changed or deleted lines are blamed. A fix that only adds lines, which is what a missed case often looks like, has no origin and is not found.
- Only candidates whose fix also changed `functional-spec.md` or `technical-considerations.md` are taken: without that answer key the question cannot be calibrated. A change to `tasks.md` or `run.md` is not an answer key.
- The card is read by a model. A wrong proposal usually fails calibration or the run before the rule, and the person who reviews the pull request sees every row.
- Three runs a side can disagree between two runs of the same case when the codebase sometimes leads the model to the point on its own. A rule proven on such a case may not be needed.
- The original request is not in the history of the spec. It comes from `context/evals/inputs.json`, `--inputs` or the Jira description of the spec's own ticket. A request that already names the answer makes the case pass without the rule.
- A tree has no history, but the run is not sandboxed: it can still read the original repository if it goes looking. The spec runs carry `--strict-mcp-config` so that no tracker is connected, and `score` flags a run whose output names the bug's ticket. A work directory whose path names the ticket is refused.
- A pass on one case does not show a rule is harmless: nothing yet measures what a rule adds to a clean spec.

## Version

Independent of the other plugins. Moves as three files together: `.claude-plugin/plugin.json`, the marketplace entry, and the `EXPECTED_EVALS_PLUGIN_VERSION` pin in `tests/lint-prompts.test.js`.
