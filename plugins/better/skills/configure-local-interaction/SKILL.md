---
name: configure-local-interaction
description: >-
  Give agents a way to run this project and poke it. Writes
  context/interaction/instance, a script that starts an isolated local
  instance for the current checkout — its own ports, data and names, so
  worktrees never collide — and prints how to reach it (URLs, sign-in,
  commands, log paths) as JSON; writes context/interaction/interaction.md,
  the record of which surfaces exist and what each is for; and proves both by
  running them on this machine. Run it once per repository, and again on any
  machine where the instance will not come up. Directly invocable; local
  targets only.
argument-hint: ''
---

# Interaction — Setup and Proof

An agent that has to observe a behaviour needs a running copy of the project that is its own. Work on a feature or a bug fix often happens in a git worktree while another copy of the project is already running from the main checkout, so the default port is taken and a shared database would be changed by two runs at once. Nothing about a running instance can therefore be assumed in advance: it is started on demand, and it tells its caller where it is.

This skill produces two files, proves them, and leaves a pointer to them in `CLAUDE.md`.

- `context/interaction/instance` — a script. It starts an instance that belongs to the checkout it is run from, and prints a description of that instance. It is the only way an agent starts, resets or stops the project.
- `context/interaction/interaction.md` — the record. It says which surfaces the project has, what each is for, what cannot be reached, and how the tests run. It holds nothing that varies between instances: no port, no URL, no absolute path.

Both are committed, and everyone who clones the repository shares them. A script that was correct on another machine can fail here — a missing runtime, an image that was never pulled — so the proof runs even when the files already exist.

You write those two files, supporting files next to them under `context/interaction/` (a compose file, a `.gitignore`), one section of the repository's root `CLAUDE.md`, and nothing else by hand. The script may create local configuration the project's own instructions tell a developer to create, such as a copy of a sample config file, when that file is git-ignored. You do not change the application's code, its tests, or its existing build and deployment files to make it start. An application that cannot start without such a change is a finding you report, not a problem you fix.

## The script contract

`context/interaction/instance <verb>`, run from anywhere inside the checkout. It is a shell script that needs nothing beyond what the record's `Requires` line names.

- `up` — start this checkout's instance and print its description. On a checkout that has no instance yet it does everything a fresh clone needs: install, create the data store, build the known state. An instance that `up` has to start always starts in the known state, whatever the last one left behind. When the instance is already up it starts nothing, changes nothing, and prints the same description. It returns only when every surface is usable — the first request through any of them, a sign-in included, succeeds — or fails.
- `reset` — return this instance's data to the known state. Safe to run any number of times. Restoring needs no network.
- `info` — print the description of the running instance and start nothing. Exits non-zero when no instance is up.
- `down` — stop this instance and remove what it owns outside the checkout: containers, networks, volumes that hold its data. Shared caches stay, and so may the snapshot of the known state. Exits zero when nothing was running.

Rules every verb follows:

- **Identity comes from the checkout.** The instance name is derived from the absolute path of the checkout root (`git rev-parse --show-toplevel`): a short project slug plus a short hash of that path. Two worktrees of one repository get two names; the same worktree always gets the same one. Every container, network, volume, database and process the instance owns carries that name.
- **Ports are found, never assumed.** `up` picks a port that is free at that moment — by probing upward from the project's default, or by letting the runtime assign one and reading it back — and retries on the next one when binding fails. The chosen values are kept in `context/interaction/.state/`, which is git-ignored, so `info`, `reset` and `down` find the same instance.
- **Data belongs to the instance.** Its data store is a file inside the checkout or a resource carrying the instance name. Downloaded images and installed packages are shared between instances and named after the project, so a second worktree does not repeat the download.
- **Orphans are removed.** A checkout can disappear without `down` ever being run: a worktree is deleted by hand, or removed automatically when the session that used it ends. Its instance then keeps running and holds its port with nothing left to stop it. So the script marks everything an instance owns with the project and the absolute path of its checkout — labels on the runtime's resources where the runtime has them, otherwise a small registry file under the user's cache directory, never inside a checkout — and `up` begins by looking at every instance of this project and removing, as `down` would, each one whose checkout is gone, saying on stderr which it removed and why. A checkout is there when its path holds the repository's `.git` entry — a directory in the main checkout, a file in a worktree. The directory by itself is not the test: removing a worktree can leave an empty directory behind while the instance still mounts something inside it, such as a volume for installed packages, and an instance that keeps its own checkout path alive would never be removed. An instance whose checkout still exists is never touched, whether it is running or not; one that carries no checkout mark is left alone too; and nothing that does not carry this project's mark is looked at.
- **The known state is one state.** It is built once — from the project's own seed or demo data, plus whatever a surface needs, such as a user to sign in with — and saved as a snapshot the data store can restore: a copy of a file, a dump, a template database. `reset` restores the snapshot; it does not build the data again. Every `reset` therefore gives the same records with the same ids and values, even when the project's loader is random or downloads something. The script rebuilds the snapshot by itself when what it was built from has changed — the schema, the seed files — so a checkout that adds a migration gets a known state that has it. The rebuild happens in whichever verb next restores the snapshot, `up` or `reset`, and is the only time either may need the network again.
- **Tracked files are never changed.** No verb modifies a file git tracks. A file some tool rewrites in place — a lockfile, a generated config — reaches the instance as a git-ignored copy, and the tracked one stays as it is.
- **stdout carries the description and nothing else.** `up` and `info` print one JSON object to stdout. Progress, warnings and errors go to stderr. A failing verb exits non-zero with a message that says what failed and what to check.

The description:

```json
{
  "instance": "crm-3f9a2c",
  "root": "/Users/dev/worktrees/crm-fix-login",
  "shell": "docker compose -p crm-3f9a2c -f context/interaction/compose.local.yml exec -T app",
  "surfaces": {
    "web-ui": {
      "url": "http://localhost:3417",
      "sign_in": { "user": "agent", "password": "local-only" }
    },
    "data": {
      "run": "docker compose -p crm-3f9a2c -f context/interaction/compose.local.yml exec -T app bin/rails runner"
    },
    "logs": { "path": "log/development.log" }
  }
}
```

`shell` is the prefix that runs a project command inside the instance's runtime; it is an empty string when commands run directly on the host. Each key under `surfaces` matches a `## Surface:` in the record. A surface reached over the network has `url`; one reached by a command has `run`, the prefix to put before the argument; one read from disk has `path`, relative to `root`. A surface that needs a login has `sign_in`. `shell` and `run` are prefixes for a shell that splits words: a caller appends its argument and runs the whole line with `bash -c`.

## The record

```markdown
# Interaction

## Status: configured

Discovery ran on [date]. This file is shared with everyone who clones the repository and holds no secrets. Run the `configure-local-interaction` skill after cloning to prove the instance comes up on your machine.

Asked and answered with nothing: [what was looked for and not found — "no other services", "no CLI"].

## Instance

- Script: `context/interaction/instance` — `up`, `reset`, `info`, `down`
- Runtime: Docker, image `ruby:3.4` (the version CI uses)
- Requires: Docker running; network on the first `up` (image and packages)
- First `up`: several minutes on a machine that has not run it; later ones start in seconds
- Known state: the project's seed and demo data, plus the `agent` user; the same records after every `reset`

Run `context/interaction/instance up` and read the JSON it prints. Every URL, command and path below comes from that output, never from a default. `shell` and `run` are command prefixes: append the argument and run the whole line with `bash -c`. Run `reset` before a check that depends on the data, and `down` when the work is finished.

## Surface: web-ui

- Reach: the surface's `url`, through whatever browser tool the session has
- Sign in: the surface's `sign_in` values
- Verify: after signing in, the Accounts page lists the seeded accounts
- Use for: any behaviour a user sees on a screen

## Surface: data

- Reach: the surface's `run` prefix followed by a Ruby expression
- Verify: `puts Account.count` prints a number above 0
- Use for: confirming what an action stored

## Depends on: payments-api

- Mode: stub
- Provided by: the `payments-stub` service the instance starts
- Limit: a behaviour that needs a real charge cannot be observed here

## Suite

Commands run through the description's `shell` prefix.

- Prepare: `RAILS_ENV=test bin/rails db:prepare`
- Narrow: `bundle exec rspec <file>`
- Full: `bundle exec rspec`

## Limits

- The inbound-email crawler needs an IMAP mailbox. Not reachable locally.
- The demo loader is random, so the known state differs from one machine to another. It is the same after every `reset` on one machine; a check reads the values it needs instead of expecting ones written down elsewhere.
```

Field rules:

- `## Instance` says where the script is, what executes the project and where that choice came from, what a machine must have, how long a first start takes, and what the known state contains. `Requires` names a tool, a login, or an environment variable by name.
- `## Surface:` is one way an agent reaches the running project: a web UI, an HTTP API, a CLI, a data store, logs, a queue, a mail catcher. Its name is its key in the description. `Reach` says how, in terms of the description's fields. `Verify` is a real interaction through the surface that returns something the known state contains — never a liveness call. `Use for` is plain prose telling an agent which kinds of behaviour to observe there.
- `## Depends on:` is something the project needs running that this repository does not contain. `Mode` is `image` (a published image at a named tag, started by the script) or `stub` (a stand-in). A stub always carries a `Limit` line naming what it cannot show. A dependency the script cannot start — a sibling checkout, a shared remote environment — is written under `## Limits` with what was found.
- `## Suite` holds the test commands: how to prepare, how to run one file, how to run everything. Tests are not a surface; a run reads this section to establish which tests fail before it starts. The test data store is per checkout like any other.
- `## Limits` lists what cannot be reached or relied on here, so a behaviour that depends on it goes to a person instead of to a check that cannot work.
- Neither file holds a secret. The username and password the script creates for the local instance are not secrets and are printed in the description, because an agent needs them to sign in.
- `## Status: none` is a valid record, written without a script. It says discovery ran, when, and why there is nothing to run — a library, a set of documents, a project not runnable yet.
- The record never says on which machine it was proven. That is found by running the script.

## Step 1 — Inventory

Silently, before any question, and without starting anything. Read what the repository says about running itself, then what this machine has.

- The repository: compose files, Dockerfiles, a devcontainer, a Procfile, package scripts, a Makefile or Justfile, `bin/` and `scripts/`, sample config and env files, CI workflows (they hold a recipe that is known to work), the README and contributor docs, agent instruction files, seed and fixture tasks, the test configuration.
- What kind of thing it is: a web application, an API, a CLI, a worker, a library. That decides which surfaces can exist.
- What it needs beyond itself: a database, a queue, a cache, other services, third-party APIs.
- Where it fixes a value an instance must own: a hard-coded port, a database name, a data directory, a container name. Each one has to be overridable for two instances to coexist; note how — an environment variable, a flag, a config file the script can write.
- This machine: the runtimes the project asks for and the versions present, whether Docker is running, which browser tools this session has.

Read files with the file tools. Check tools with plain single commands — `docker info`, `ruby -v`, one `command -v` naming every tool you want to know about — never a shell loop or a compound script, which the host's permission check cannot classify and an unattended run is denied. A check that exits non-zero because the tool is absent has answered the question; do not repeat it another way.

Files describe intent, not behaviour. A compose file can be a production deployment, and a README can be years old. Nothing from this step counts until Step 5 has run it.

## Step 2 — Route on what exists

Read `context/interaction/interaction.md` and check for `context/interaction/instance`.

- Neither exists → Step 3.
- `## Status: none` → say when discovery ran and why it found nothing to run, then ask with `AskUserQuestion`: **Run discovery again** or **Keep as is**. Keep → stop.
- `## Status: configured` with the script → the setup exists. Do not plan or write anything yet: go to Step 5 and run the script as it is, then follow "When the files already exist". If the user asked to add or change a surface or a dependency, run Step 3 for that part only, amend the script for it, then prove.
- A record without a script, or a script without a record → treat the one that exists as inventory and go to Step 3.

When `AWOS_UNATTENDED` is set: with no script, end the run with a report that says so. With a script, prove it as in Step 5, ask nothing, write nothing; the report carries what passed and what did not.

## Step 3 — Plan the instance

Decide how the project runs locally, from the inventory.

- The runtime. A way of running that both the repository describes and this machine can execute is a candidate. Exactly one → take it and say so in one line with the evidence. Several → ask with `AskUserQuestion`, each option carrying its evidence and what it costs (a download, a build, a tool to install). None → say what is missing and ask whether to install it or stop.
- Isolation. For every fixed value the inventory found, decide how the script overrides it per instance. A value that cannot be overridden without changing the application's code means two instances cannot coexist: record that under `## Limits` and have `up` refuse to start a second one, naming the instance that holds the value.
- The known state. Find the project's own way to load data: seed tasks, fixtures, a demo-data loader, the recipe CI uses. The snapshot is built from those, and you decide how this data store takes and restores one, and which files the snapshot depends on. When the project has no loader, the known state is the smallest one a `Verify` can read, and the record says so under `## Limits`.
- The surfaces. One per way the project is actually reached. A web application has a UI surface; add a data surface and a logs surface wherever they exist, because a criterion about what was stored is checked there, not on a screen.
- The dependencies. Each thing the project needs and the repository does not contain becomes an `image` or a `stub`, or a line under `## Limits`.
- A sign-in. When a surface needs a login, `reset` creates a dedicated local user through the project's own means.

Prefer the project's own commands inside the script to new ones.

Then say the plan in a few short lines — the runtime, what will be downloaded and roughly how large, which surfaces, what the script will create that is git-ignored — and go on. Invoking this skill is the go-ahead to write these files and start a local instance; do not ask for it again. The questions this skill asks are the ones with a real choice in them: several runtimes, or a step that will not pass.

## Step 4 — Write the script

Write `context/interaction/instance` to the contract above and make it executable, with `context/interaction/.gitignore` ignoring `.state/`, and any supporting file the script needs.

**The script sets the location of the data store itself, from the instance name, on every command it runs. It never takes a connection string, a database name or a data path from the caller's environment, so `reset` and `down` can only ever reach data this instance created.**

Keep it plain: one function per verb, values the project fixes named at the top, no dependency a fresh machine lacks. A reader should be able to see from the script alone what `up` starts and what `down` removes.

## Step 5 — Prove it

Run the script the way a caller will, in this order. A step that depends on the description uses the values the script printed, never the ones you expect.

Before the first verb, note what `git status --porcelain --ignored --untracked-files=all` shows, so that a new file is visible even inside a directory git does not track yet. After `up`, after `reset` and after `down`, look again: no tracked file may have changed, and the only new untracked paths are the ones this skill writes. A verb that changed a tracked file has failed its step, even when everything else worked.

Start with `info` when the script already existed. An instance that is up for this checkout may be in use by other work, and the proof resets its data and stops it. Ask with `AskUserQuestion`: "An instance is already running for this checkout. Proving the setup resets its data and stops it." with **Prove anyway** and **Stop**. On stop, and unattended, leave it running as it was, write nothing, and report that the setup was not proven because an instance was in use. `info` exiting zero is what counts as up; a half-started instance that `info` rejects is not in use, and the proof's `up` takes it over.

1.  `up`. It exits zero, stdout parses as one JSON object, and the object has `instance`, `root`, `shell` and every surface the record names.
2.  Each surface's `Verify`, through that surface. A UI is verified through a browser tool when this session has one; when it has none, verify what an HTTP request can show and say in the report that the UI was not driven.
3.  `info` prints the same description as `up` did. A second `up` starts nothing and prints it again.
4.  Run `reset` first, because a `Verify` in step 2 may itself have written data — a sign-in often does. Then take a fingerprint of the known state through the data surface: the row counts of the main tables, and two or three values a rebuild would not reproduce by chance, such as the name and id of a particular record. Change something through a surface — add a record, delete one — run `reset`, and take the fingerprint again: it is identical. Run `reset` once more: identical again. A `reset` that leaves different data has failed, however plausible the data looks.
5.  The Suite's `Prepare` and one `Narrow` run, through `shell`.
6.  Change something through a surface once more, then `down`. `info` exits non-zero, the port no longer answers, and nothing carrying the instance name is left.
7.  The collision check. Hold the port the instance just used with a throwaway listener, run `up`, and confirm the description names a different port, the surface answers there, and the fingerprint is the known state's — the change made before `down` is gone. Stop the listener and run `down`.
8.  The orphan check. Create a stand-in for an instance whose checkout is gone: the smallest thing the runtime allows — an idle container, a registry entry with a harmless process — marked exactly as the script marks an instance of this project, with a checkout path that is an empty directory: the path exists and holds no `.git` entry, which is what a removed worktree looks like when a mount kept its directory. Create a second one the same way whose checkout path is a real checkout, such as a temporary directory in which `git init` was run. Run `up`: the first stand-in is gone and stderr names it, the second is still there, any real instance of another checkout is as it was, and this checkout's instance is up. Remove the stand-ins you created, whatever the outcome, and run `down`.

While proving:

- A command that starts a long-running process runs in the background with its output redirected to a file — never piped into `tail`, `grep` or `head`, which then wait on the open pipe. The first `up` can take minutes; give it the time the downloads need, and treat ten minutes without output as a failure.
- A step that fails in any run has failed, even when it passed in another. A surface that works most of the time is not usable by a check.
- A failing step is yours to solve. Read the output, correct the script, and run the step again from a clean `down`. The fix stays inside what this skill may write.
- A tracked file a verb changed is put back before anything else. When it was clean at the start of the run, restore it from git. When it already carried the user's uncommitted changes, do not restore it from git, which would discard them: stop and tell the user which file the script touched.
- When a step still fails after you have tried what the inventory offers, ask with `AskUserQuestion`: "Could not get [step] to pass: [what was tried and what came back]. What now?" with **Record it as a limit** (the surface or dependency goes under `## Limits` with the failure), **I will fix it and tell you** (wait, then run the step again), and **Stop**. A script this run created whose `up` cannot pass is not left in the repository: remove what this run wrote, report, and stop.
- A failure that belongs to this machine and not to the script — an absent runtime, a login that expired, no disk space — is reported with the one action that clears it, and the files are left as they were.

## When the files already exist

The script is committed and shared, and it passed on the machine that wrote it. A later run starts from that: it runs the script unchanged, and changes it only for a reason the run has seen. A script that passes is not rewritten, restructured or tidied.

Every step passed. The proof shows that what is recorded still works, not that the record is complete. Compare the inventory from Step 1 with the record: something the project now has that the record does not name — a new service, a new way to reach the project, a new dependency, a changed way to load data — or something the record names that is gone. For each difference, run Step 3 for that part, amend the script and the record, and prove again. A record that breaks a field rule above — a value in it that differs from one instance to the next, such as a port, a URL or an absolute path — is a difference too. A path relative to the checkout is the same in every instance and may stay. With no difference, write nothing and report.

A step failed. Finish the remaining steps on the unchanged script first, so one amendment answers every failure, then decide for each whose failure it is, from the output.

- This machine's: the failure is about something the record's `Requires` line names, or about the machine itself — a tool that is absent, a daemon that is not running, a login that expired, no network, no disk space. Report the one action that clears it. Change nothing.
- The script's: the project moved under it — a renamed task, a new required setting, a new dependency, a version that changed — or the script has a fault this machine exposed, such as a command that behaves differently on this operating system, or the script does not do what the contract above requires, as one written before a rule existed may not. Amend it.

Amending:

- Make the smallest change that lets the failing step pass, and write a fix that holds on the machine the script came from as well as on this one. A fault that only one operating system shows is fixed by a command that works on both, not by swapping one for the other.
- Keep what callers and other checkouts depend on: the verbs, the keys of the description, the way the instance name is derived, the layout of `.state/`. Changing the naming would orphan instances that are running from other worktrees.
- Keep the runtime. Moving the project to another runtime is a new plan: say why the recorded one no longer works and ask before doing it, as Step 3 does for a choice of runtime.
- After any change to the script, run the whole proof again from a clean `down`. A fix inside `up` can break `reset`. A change to the record alone needs no new proof.
- Update the record only where the change reaches it: a `Requires` line, a surface, a limit. The `CLAUDE.md` section is rewritten only when it is missing or differs from the one this skill writes.

When the script cannot be made to pass, put it back as it was when the run started, report what failed and what was tried, and stop. A script that existed before the run is never removed by it.

The report lists every change to the script and the record with its reason in one line each, so the commit can be reviewed.

## Step 6 — Write the record

Write `context/interaction/interaction.md` in the format above with `## Status: configured`, naming only surfaces whose `Verify` passed in Step 5. When the record already existed, change only what "When the files already exist" allows. Nothing about this machine is written.

When there is nothing to run, write `## Status: none` with the discovery note, and no script.

Then make the setup known to every session that works in this repository, not only to the ones that read the record. The root `CLAUDE.md` gets one section, and the section is a pointer — the detail stays in the record, so the two cannot drift apart:

```markdown
## Running the project locally

`context/interaction/instance up` starts an instance of the project that belongs to this checkout and prints JSON with its URL, sign-in and commands. Use it whenever a change has to be seen working, and take every port, URL and path from that output, never from a default. `reset` returns the data to the same known state every time; `down` stops the instance. What can be reached, what cannot, and how the tests run: `context/interaction/interaction.md`.
```

A section with that heading already in the file is replaced; otherwise the section is appended; a repository with no `CLAUDE.md` gets one holding only this section. Nothing else in the file is touched. A `## Status: none` record writes no section.

## Step 7 — Report

One table: each step of the proof and each surface, and whether it passed here. Then the limits recorded, the files to commit (the `CLAUDE.md` section among them), the git-ignored files the script creates, and the one action left for the user if any. Say that the instance was stopped, and give the one line a caller uses: `context/interaction/instance up`.

## Rules

- A surface enters the record only after its `Verify` has passed against a description the script printed.
- Nothing that differs between instances is written in the record — no port, URL or absolute path — and none is fixed in the script without a fallback.
- `reset` restores; it never regenerates. The script changes no file git tracks.
- `up` removes instances whose checkout is gone, and only those.
- A fixed-choice ask is an `AskUserQuestion`, never a numbered list in prose.
- Never write a secret. Name environment variables and logins; the only credentials in either file are the ones `reset` creates for the local instance.
- Never read another repository to write this one's files.
- Leave nothing running that this run started.
