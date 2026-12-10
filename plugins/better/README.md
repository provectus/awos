# Better Plugin (experimental)

The `better` namespace holds experimental, higher-rigor forks of core AWOS commands. It holds one command, `/better:implement`, and one skill, `/better:configure-local-interaction` (described at the end of this page). `/better:implement` takes an agreed spec from its technical plan to verified completion. It splits the work into units, delegates each, keeps its state in a `run.md` checkpoint next to the spec, and does not call the spec done until every acceptance criterion has been checked against the agreement.

## Install

Requires an AWOS core installation in the project (`npx @provectusinc/awos`) — the command reads the spec directories core creates and hands off to `/awos:hire`, `/awos:architecture` and `/awos:product`. Then:

```
/plugin install better@awos-marketplace
```

If the marketplace is not registered yet: `/plugin marketplace add provectus/awos`.

## Usage

```
/better:implement            # the next spec whose functional spec is not Completed
/better:implement 014        # a specific spec, by number or name
/better:implement 2.3        # one unit of a spec that already has a run.md
```

Run it on a spec that has both `functional-spec.md` and `technical-considerations.md`; the command makes its own split from the technical spec. A spec that already has a `run.md` resumes from it; delete the file to split again.

## What it does differently

1. **The split is internal.** The command derives vertical slices of units from the technical spec, lists under each unit the acceptance criteria it realizes (copied verbatim from the functional spec), and assigns an agent per unit by introspecting the `Agent` tool's description block. The plan is not put to the user for review: the spec and the technical spec are the agreement, and the human confirmed those. The only question the split asks is about a staffing gap — a unit no installed agent covers — and the default is to run it under `general-purpose` with the gap on record.
2. **`run.md` is the checkpoint.** Written in the spec directory before anything runs and before the first question, updated after every step: the units, the agent each ran under (with any substitution named), the criteria each realizes, the evidence, the marks. An interrupted or blocked run resumes from it.
3. **Delegation by path, verbatim.** A subagent gets the paths of the three documents and its unit's block copied from `run.md` unchanged — never a re-authored brief, which is where fidelity to the agreement leaks. A subagent solves execution problems — failing tests, build errors, missing dependencies — itself and never returns them as questions. It returns a question only when the agreement leaves a decision open, and even then it builds on the reading the agreement best supports and returns the question with that reading, so the run goes on.
4. **Every report is a claim.** The orchestrator spot-checks each subagent report against the files and the quoted command output, then checks the unit's criteria itself while the work is fresh: `[x]` only for behaviour observed in the running application — a passing test or a reading of the code leaves the criterion `[?]` — `[ ]` with what failed, `[?]` with why it could not be checked here, including a criterion that rests on a reading the user has not confirmed. A unit that fails is re-delegated once with its failure in the brief; a second failure stops the run with the evidence.
5. **Verification is the exit criterion.** After the last unit the whole is checked against the agreement — every criterion, the Out-of-Scope list, the technical decisions and recorded assumptions. A failed criterion becomes one rework unit; a second failure stops the run with the evidence instead of a third attempt. A criterion the orchestrator could not observe gets a verification unit first — a subagent observes it in the running application, with nothing stubbed and only through a browser or client the run starts itself, never the user's screen, and quotes what it saw — and only a criterion no automated check can reach stays `[?]`. What is still open goes to the user at the end: the `[?]` criteria in one multi-select question, each with the steps to check it, and each assumed reading confirmed or redirected to a rework unit. The user confirms a checklist; they never design the tests. Nothing is asked between the split and this step. Only when every criterion is `[x]` do both documents move to `Completed`.
6. **Product drift is reported, not applied.** When the implementation made the architecture or product definition inaccurate, the report names the `/awos:architecture` or `/awos:product` command to run, with a prompt.
7. **Unattended runs ask nothing.** With `AWOS_UNATTENDED` set every question takes its default, and an open item — an unconfirmed `[?]` criterion, an unanswered question, a unit that failed twice — leaves the run `blocked` and resumable with `run.md` holding the reason.

8. **Every finished slice is a commit.** Before anything runs the command records a baseline — the branch, the dirty paths, the tests already failing — and branches off the default branch to `awos/<spec directory>`. When a slice's last unit is done it stages the run's own changes by path, never the baseline's dirty paths, and commits them in the repository's own message convention, writing the SHA under the slice in `run.md`. A blocked run lists what it left uncommitted. Outside a git repository the step is skipped and the report says so.

9. **A local instance when the project has one.** When `/better:configure-local-interaction` has set the project up, the run starts the application through `context/interaction/instance`, takes every URL and sign-in from the JSON it prints, runs `reset` before each criterion that depends on data, and writes data that no UI or API can create through the data surface, naming the write in the evidence. A criterion whose behaviour is what a dependency listed as a limit does stays `[?]`, without a verification unit. A unit is observed only once the instance runs its code, and a check through a dependency stub the record lists counts, because the stub replaces an outside service, not the application. Subagents get the same instruction in their brief. The run stops the instance it started at the end and leaves one that was already running; it resets such an instance only when you allow it in the question it asks before the first unit. When the project has no instance yet, or `up` fails, the same question offers to run `/better:configure-local-interaction` now (about 15–20 minutes); the skill runs in a subagent, its questions come to you, and its files are committed on their own before the first slice. A setup that does not finish is stopped and kept out of every commit, also when the run is interrupted during it and resumed. When `up` fails because of the machine, such as a container runtime that is not running, the question asks you to take that action and retry instead. Unanswered or unattended, the run goes on without an instance. Without the files the run observes as before and names the skill in its report.

The orchestrator never edits code, configuration or schemas itself; every change is made by a subagent it delegates to. The one change it makes to the repository is the commit of a finished slice.

## Outputs

| File                          | Contract                                                                                                                                                                                              |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run.md`                      | New. The run's checkpoint and report: slices, units, agents, criteria with marks and evidence, a `## Verification` ledger and an `## Open` list. `Status: running`, `blocked` or `verified`.          |
| `functional-spec.md`          | Acceptance criteria ticked as they are verified; `Status: Completed` once every one is `[x]`.                                                                                                         |
| `technical-considerations.md` | `Status: Completed` together with the functional spec. Never edited otherwise.                                                                                                                        |
| Git commits                   | One per finished slice, on `awos/<spec directory>` when the run started on the default branch, plus a final commit of the spec directory when the repository tracks it. Only the run's own changes.   |
| Chat report                   | Opens with `Implementation run complete.` — the line the profiler plugin reads — then status, units, criteria, substitutions, open items and the next command. `/profiler:implement` works unchanged. |

## `/better:configure-local-interaction`

Gives agents a way to run the project and poke it. It needs no AWOS core installation and no spec; run it once per repository.

```
/better:configure-local-interaction
```

It reads how the repository says it runs, then writes and proves:

| File                                 | Contract                                                                                                                                                                                                                                                               |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `context/interaction/instance`       | A script with four verbs. `up` starts an instance that belongs to the current checkout and prints JSON with its URL, sign-in and commands; `reset` returns its data to the same known state every time; `info`; `down`.                                                |
| `context/interaction/interaction.md` | The record: which surfaces exist (web UI, API, data store, logs), what each is for, what the project depends on and in what form, how the tests run, and what cannot be reached locally. It holds no port, URL or absolute path — those come from the script's output. |
| `CLAUDE.md`                          | One section, "Running the project locally", pointing at the two files above, so any session in the repository knows how to start the project.                                                                                                                          |

The instance is named after the checkout's path, picks a free port when it starts, and keeps its own data, so every git worktree gets a separate instance and two agents working in two worktrees never share a port or a database. Downloaded images and installed packages are shared between instances.

The aim is an instance that works as fully as it can be made to. The skill reads the project's configuration to find what it depends on and gives each dependency the first form that works:

1. **Run for the instance** — the same engine in a container, or an emulator of a managed service. Everything the project writes to takes this form, so no two worktrees share data.
2. **A real non-production instance** — for a service that cannot be run locally. The user chooses the environment; on an AWS project the skill looks for candidates with the AWS CLI, read-only. A service on a private network is reached through a tunnel the instance opens on its own port, one per worktree.
3. **A stub** — for a service that cannot be reached, one the user did not choose to use for real, or one billed per call that the user chose not to pay for. A stub is made when the application can be told where the service is and something shows what the service answers. It refuses requests it has no answer for and logs the ones it received. A project with many such services gets one stub server and one answers file per service.
4. **Recorded as a limit** — only when no stub can be made, with the reason: the address is fixed in code, or nothing shows what the service answers.

The user decides which real services the instance may use, and, per service, whether one billed per call is used for real. Every dependency found ends in the record in one of these forms, and the report lists them all in one table. A limit is a fact about the project: something the machine is short of, such as memory for one more container, is reported with the action that clears it and is not written into the record.

The instance's processes get an environment the script assembles: the developer's shell and `.env` are not inherited, apart from the credentials a chosen real service needs, which the record names. When the application fetches its credentials from a secret store, the instance has a store of its own: the script copies into it only the secrets of the real services the user chose, then writes generated ones for everything local or stubbed.

A worktree can be deleted without `down` being run — Claude Code removes its own worktrees when a session ends — which would leave the instance running with nothing to stop it. Each instance is marked with the checkout it belongs to, and `up` first removes the instances of this project whose checkout is gone. A checkout counts as present only when its path still holds a `.git` entry, because an instance that mounts something inside the checkout can keep an empty directory there after the worktree is removed.

Two things to know when working in worktrees:

- Commit the generated files to the default branch. A worktree holds only tracked files, and the worktrees Claude Code creates for subagents branch from the default branch unless `worktree.baseRef` is `"head"`.
- Do not list `context/interaction/.state/` in `.worktreeinclude`. It holds one instance's port and data, and a new worktree has to start with its own.

Every line is proven by running it: each surface is exercised with the values `up` printed, `reset` is checked against a fingerprint of the data, the instance's secret store is checked against the record and against the names the application asked for, `up` is run once with its port held busy to confirm it moves to another, and once with a stand-in orphan to confirm it is removed. Run on a repository that already has the files, the skill runs the script unchanged and amends it only where a proof step fails or the project has changed. `/better:implement` uses the script when the files exist, and offers to run this skill when they do not. The instance itself always runs on the local machine.

## Plugin structure

```
better/
├── .claude-plugin/plugin.json   # manifest (independent version line)
├── commands/implement.md        # /better:implement
├── skills/configure-local-interaction/
│   ├── SKILL.md                 # /better:configure-local-interaction
│   └── references/dependencies.md   # finding dependencies and the form each takes
└── README.md
```

## Status

Experimental. The deliverable contract — ticked criteria and `Status: Completed` in both documents, plus the additive `run.md` — is stable; the split, delegation and rework flow may change between versions. If the experiment proves out, the flow moves into core.
