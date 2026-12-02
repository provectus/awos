# CLAUDE.md

## What This Repo Is

This repo contains **two distinct things** that live side-by-side:

1. **The AWOS framework** — markdown files in `commands/`, `templates/`, `claude/`, `scripts/`, and `plugins/`. These are the actual product: AI-agent prompts, document templates, and a Claude Code plugin. They never execute as code in this repo; they get copied into a user's project.
2. **The installer** — JavaScript code in `src/` and `index.js` (entry point). Published to npm as `@provectusinc/awos` and runnable via either Node (`npx`) or Bun (`bunx`). Its only job is to copy framework files into a user's project. See `src/CLAUDE.md` for installer internals.

When working here, identify which layer your change touches. Editing a prompt under `commands/foo.md` is product work; editing `src/services/file-copier.js` is installer work.

## Where the Project's Knowledge Lives

This repo keeps its own `context/sources/sources.md`, the same file the `configure-external-sources` skill writes for any AWOS project. Read it before looking for an issue, a discussion, a call, or a sister repository: it records each source, what it is for, and how to reach it. The file is committed and holds no credentials. Access is personal, so run the skill once per clone to connect your own session.

## Critical Rule: Do Not Run the Installer Here

**Never run the installer inside this repo** — neither `npx @provectusinc/awos` / `npx ./index.js` nor `bunx @provectusinc/awos` / `bun index.js`. The installer creates `.awos/`, `.claude/`, and `context/` directories — running it here pollutes the source tree with copies of files that already exist as originals. To test installer changes, run it against a separate scratch project as described in `CONTRIBUTING.md`.

## Common Commands

```sh
# Format check — CI-enforced quality gate (pick one runner):
npx prettier . --check
bunx prettier . --check
npx prettier --write .     # auto-format before committing
bunx prettier --write .

# Run the test suite (no npm deps; node --test built-in):
npm test                   # all four layers (markdown lint, installer, fixtures, engine)
npm run test:lint          # Layer 1 — static prompt linter
npm run test:installer     # Layer 2 — installer unit tests
npm run test:fixtures      # Layer 3 — fixture-project end-to-end
npm run test:coverage      # prints per-file coverage table for src/
npm run test:coverage:gate # fails if coverage drops below env thresholds
bun test --coverage tests/ # local cross-runtime coverage (Bun version)

# Behavioral checks (does Claude actually do X) are manual: run the
# command in a scratch project as described in CONTRIBUTING.md.

# Test installer against a separate project (pick one runner; $AWOS_REPO is the absolute path to this repo):
cd ~/some-scratch-project
npx $AWOS_REPO/index.js
bunx $AWOS_REPO/index.js
bun $AWOS_REPO/index.js          # direct exec also works
npx $AWOS_REPO/index.js --dry-run   # preview only
```

The installer runs on **Node 22+ or any recent Bun**. It uses only standard JS built-ins (`fs`, `path`) via CommonJS `require`, which both runtimes support — do not add npm dependencies or runtime-specific APIs without strong justification, as that would break cross-runtime compatibility.

## Testing

The repo has a three-layer test suite under `tests/`, all built on Node's `node:test` built-in — no npm dependencies. See `tests/README.md` for the detailed reference.

1. **Static prompt linter** (`tests/lint-prompts.test.js`) — symmetry, frontmatter, marker presence, cross-references, dimension DAG, copy-table consistency, and grep-style checks for required substrings inside prompt bodies.
2. **Installer unit tests** (`tests/installer/*.test.js`) — exercises the installer services against temp directories.
3. **Fixture projects** (`tests/fixtures.test.js` + `tests/fixtures/<name>/`) — real installer runs against representative pre-install trees, with manifest-based assertions.

All three layers run in CI via `npm test`, which also runs the engine test layer (see "Running the engine tests" below).

### Coverage

`npm run test:coverage` runs the full suite under Node 22's built-in `--experimental-test-coverage` and prints a per-file table for `src/**` (the installer entry point `src/index.js` is excluded — it's just CLI plumbing). `npm run test:coverage:gate` adds three threshold flags that fail the run when coverage drops below the configured floor.

CI runs both: a non-blocking **coverage-report** job that just prints the table, and a **coverage-gate** job that enforces hardcoded thresholds. To raise the floor, edit `COVERAGE_LINES` / `COVERAGE_FUNCTIONS` / `COVERAGE_BRANCHES` in `.github/workflows/quality-check.yml`.

Local Bun fallback: `bun test --coverage tests/` produces an equivalent table (slightly different column set) when Node isn't installed.

There is no automated behavioral layer. Whether Claude actually does what a prompt says is checked by running the command in a separate scratch project, as described in `CONTRIBUTING.md`.

### Tests must narrate what they checked

Output that says `N events found` or `M pass` tells you the suite ran, not what was validated. `assert.*` failure messages should name the contract being violated, not just dump a diff. Anyone reading the test output should understand which contracts were verified without opening the test source.

### Adding tests for new contracts

When a change introduces a structural contract — frontmatter key, marker pattern, migration, copy-table entry — its test ships in the same PR. Surface-area contracts (something a grep can catch) go to Layer 1. Mechanical contracts (installer behavior, migration idempotency) go to Layer 2 or 3. Behavioral contracts ("Claude must actually call X") have no automated layer; verify them by hand in a scratch project and note the run in the PR.

## Architecture: The Two-Folder Customization Model

The installer copies files into **two destination folders** with different semantics — this is load-bearing for the whole UX:

| Source             | Destination              | Semantics                                                                |
| ------------------ | ------------------------ | ------------------------------------------------------------------------ |
| `commands/`        | `.awos/commands/`        | Framework internals. Overwritten on every update.                        |
| `templates/`       | `.awos/templates/`       | Framework internals. Overwritten on every update.                        |
| `scripts/`         | `.awos/scripts/`         | Framework internals. Overwritten on every update.                        |
| `claude/commands/` | `.claude/commands/awos/` | Thin wrappers. User-editable customization layer — preserved on update.  |
| `claude/agents/`   | `.claude/agents/awos/`   | AWOS-shipped subagents (the blind `spec-verifier`). Preserved on update. |

Each file in `claude/commands/{name}.md` is a tiny wrapper that points at `.awos/commands/{name}.md`. Users add custom instructions in the wrapper without losing them on update. When you add a new command, you must add both the full prompt in `commands/` AND a wrapper in `claude/commands/`. The copy table is defined in `src/config/setup-config.js`.

`claude/agents/` holds the subagents AWOS itself ships (today only `spec-verifier`, which `/awos:spec` dispatches). They install into the `awos/` subfolder of `.claude/agents/` — Claude Code scans that directory recursively and identifies an agent by its `name` frontmatter, not its path — so installer-owned files never sit next to the specialists `/awos:hire` writes into the root. The root of `.claude/agents/` stays user-owned; the installer never writes there.

**Wrapper-preservation policy.** The `claude/commands` and `claude/agents` copy operations are marked `preserveOnUpdate: true`. On every install, the file-copier scans `.claude/commands/awos/` and `.claude/agents/awos/` for files that already exist and would be clobbered. If any conflicts are found, the installer asks the user before overwriting; opting out leaves the existing wrappers untouched, while wrappers the user has never had (e.g. newly added commands) are still installed. Non-interactive runs (CI, piped, tests) default to **preserve** — silent overwrite of customizations is the bug this policy exists to prevent. CI/scripts that genuinely want a fresh sync can pass `--overwrite`; `--no-overwrite` is the explicit form of the safe default. Users who decline overwrite see a pointer to <https://github.com/provectus/awos/tree/main/claude/commands> for manual diffing.

## Architecture: Document-Centric Workflow

AWOS is **spec-driven** — all project state lives in markdown files under `context/` in the user's project, not in chat history. An AI agent can rehydrate full context by reading the files alone.

`/awos:product` is interview-only — it never reads code. `/awos:architecture` runs an unconditional codebase-gather pass on every run: in Creation Mode an existing stack becomes the architecture defaults, cited with evidence, and confirmed in normal review like any other draft; in Update Mode the same gather is diffed against the recorded architecture and each drift item is confirmed with the user (adopt / keep as recorded) — never applied silently. It also keeps reading `context/sources/sources.md` when a project has one configured — the `configure-external-sources` skill that writes it ships in the awos plugin, is directly invocable, and is offered by `/awos:spec` when the file is absent. The skill has two jobs: once per repository it records where the project's knowledge lives, one `## Source:` record per source with a `Role:` of tracker, docs, communication, vcs or infra (the file is committed and holds no credentials), and on every run it connects the current user to each recorded source and verifies with a read from the recorded scope — access is personal, so a teammate who clones the repository gets the record, not the connections. The file is a fixed path so that scripts and sibling commands can find it without introspection.

The canonical flow (each command is a markdown prompt under `commands/`):

```
Foundation (once):  /awos:product → /awos:architecture → /awos:hire
Per feature:        /awos:spec → /awos:tech → /awos:tasks → /awos:implement → /awos:verify
```

The first three are run once at project setup; the last five iterate per feature. Each command reads/writes a specific document under `context/` (e.g. `context/product/product-definition.md`, `context/spec/NNN-feature/tasks.md`). The numeric prefix on spec directories is allocated by `scripts/create-spec-directory.sh`.

**`/awos:tech` ends with a hire step.** After the tech spec is written, Step 5 collects the gaps the spec leaves (a technology inside a stack an installed project-local agent covers extends that agent; one with no covering agent is a new role), searches the `awos-recruitment` registry once per technology, asks one consent per role (install the container with its skills, or the skills added to the existing agent; install a matching registry agent instead; or skip), installs through the recruitment CLI, writes the container from `templates/agent-template.md` with its placeholders filled and nothing more (even with no skills found), and patches the rows it changes in `context/product/hired-agents.md`, which `/awos:hire` regenerates on its own whole-project pass. Hooks and MCP servers stay with `/awos:hire`; the pre-filled `/awos:hire cover …` command is the fallback when the registry is not connected, a proposal is skipped, or the run is unattended.

**`/awos:spec` is research-first.** It researches **before** it asks: a parallel research fan-out runs as soon as the topic is known (codebase via `Explore`, web via `WebSearch`/`WebFetch`, internal KB gated on `context/sources/sources.md` being `## Status: configured` with at least one non-manual source), and its findings are written into `research-notes.md` before the spec is drafted from them. Question ordering is load-bearing: a written artifact precedes every question about the feature — the research notes exist before drafting, the spec before the final-review questions — and everything the research raises, including the pain point and the scope boundaries when the prompt does not settle them, becomes a `[NEEDS CLARIFICATION: …]` marker carrying its research-backed assumption. After writing, a blind verification runs by the installed `spec-verifier` agent (`claude/agents/spec-verifier.md`, `tools: Read`, dispatched with only the spec file path). Under `claude -p` a dismissed question ends the turn, so `AWOS_UNATTENDED` runs skip the sources offer and the topic question and still produce every file. Besides `functional-spec.md` the command writes two additive artifacts nothing downstream depends on: `research-notes.md` (raw findings the tech phase can draw on) and `functional-spec.html`, a human-facing review page rendered as the final step by `scripts/render-spec.mjs` (installed to `.awos/scripts/`), a no-dependency Node script that extracts contract text verbatim from the markdown and layers on an in-session-authored view-model passed as an ephemeral temp file — the view-model is never stored in the user's project. Rendering is unconditional but non-fatal, and the command then offers (gated on the `Artifact` tool being present, strictly opt-in, never in unattended runs) to publish the page as a Claude artifact. Update Mode amends an existing spec in place with a Change Log entry.

**Implementation delegation rule:** `/awos:implement` is an orchestrator only — it reads `tasks.md`, extracts the `**[Agent: name]**` marker from each task, and delegates to a subagent. The orchestrator is explicitly prohibited from editing code itself. Preserve this contract when editing `commands/implement.md`.

## Architecture: Installer Pipeline

`src/core/setup-orchestrator.js` runs six numbered steps: init → create directories → run migrations → copy files → configure MCP → register plugin marketplace. Each step lives in its own service module under `src/services/`. The orchestrator and `setup-config.js` are the two files to touch when changing setup behavior.

## Migrations

The installer can restructure existing user projects between versions. Migration files are JSON in `src/migrations/NNN-name.json`, executed in version order. Each declares `preconditions` (`require_any`, `require_all`, `skip_if_any`, `error_if_any`) and `operations` (`move`, `copy`, `delete`, `replace_content`), and may be `optional` and carry a user-facing `notice`. The current version is stored in `.awos/.migration-version` in the user's project.

Always validate new migrations with `--dry-run` and ensure they are idempotent (re-running must be a no-op). Use `skip_if_any` to short-circuit when the migration has already been applied. See `CONTRIBUTING.md` for the migration schema.

## The Audit Plugin

`plugins/awos/` is a Claude Code plugin that adds the `/awos:ai-readiness-audit` command. The marketplace is declared in `.claude-plugin/marketplace.json` at the repo root, and the installer registers it in the user's settings during setup (`src/services/marketplace-configurator.js`).

Each audit dimension is a standalone `.md` file in `plugins/awos/skills/ai-readiness-audit/dimensions/` defining its checks and their `standards.toml` category codes. Scoring runs deterministically in the engine, not via a per-dimension subagent fan-out: the orchestrator invokes one command — `node dist/cli.js audit-core <repo> <out>` — which evaluates project-topology first (computing the flags that gate other categories' `applies_when`), then every `detected`/`computed` category across all dimensions in a single pass, writing each `<dimension>.json` plus the aggregated `audit.json`. Only the handful of `judgment` categories and the connector-backed metrics are left for the orchestrator's LLM patch step. Adding a dimension touches four places: the dimension `.md` file, its category records in `standards.toml` (each with a required `check_id`, plus `meta.dimension_order`), a `detectors/<slug>.ts` module, and one import + spread in `detectors/index.ts` (metrics likewise register in `metrics/index.ts`).

The repo has **two independent version lines**. The npm installer version is managed by release-drafter via PR labels — never bump it manually. The **plugin version** is manual: when plugin behavior changes, bump it as one deliberate commit moving three files together — `.claude-plugin/marketplace.json`, `plugins/awos/.claude-plugin/plugin.json`, and the `EXPECTED_PLUGIN_VERSION` pin in `tests/lint-prompts.test.js` (the lint exists to force exactly this three-file discipline). The engine stamps the plugin version into `audit.json` provenance and the report footer, so a behavior change shipped without a bump mislabels its audits. Magnitude tracks what that stamp labels: deliberate scoring-regime changes (weights, categories, curves, new dimensions) move major or minor; scoring bug fixes and changes that leave audit results bit-identical (command-surface removals, orchestration text, docs) are a patch (decided 2026-09-15).

### Measurement engine (TypeScript)

Scoring is additive and weighted, not A–F/0–100. Each capability **category** lives in `references/standards.toml` (numeric code, weight, definition, applicability, source bands); a dimension's score is the sum of weights for present-and-applicable categories, the audit total is the sum across dimensions, and nothing is capped. A secondary **coverage ratio** (awarded ÷ currently-defined applicable weight) is shown for intuition, and each metric carries a per-run **reliability** tag (`minimal`/`maximal`/`not-reliable` + confidence) computed from which sources were available.

The deterministic compute is a **TypeScript engine** under `plugins/awos/skills/ai-readiness-audit/`. Layers:

- `collectors/*.ts` — one per source (`git`, `ci`, `tracker`, `docs`, `incidents`); each queries its source once and emits a shared JSON artifact. Git is always available; absent sources SKIP with a reason.
- `detectors/*.ts` and `metrics/*.ts` — compute purely from collector artifacts and map to `standards.toml` categories. Complexity/scale metrics parse source with bundled tree-sitter `.wasm` grammars.
- `cli.ts` — the single dispatcher (`progress`/`render`/`rollup`/`audit-core`/`patch-judgment`/`report-context`/`patch-report`/`aggregate`/`enrich`). `render --format both --out-dir <dir>` writes `report.md` + `report.html` in one invocation.
- `audit_core.ts` — the one-pass deterministic audit: runs every `detected`/`computed` category across all dimensions, emits `judgment` checks as `PENDING_JUDGMENT` and connector metrics as `SKIP`, and writes the per-dimension JSON + `audit.json`. Connector topology flags (`has_tracker`/`has_docs_connector`/`has_incident_source`) are derived from the collected artifacts' availability. `enrich <repo> <outDir>` re-runs `auditCore` against the already-written `collected/` dir (via a `collectedDirOverride`, so it never re-collects/overwrites connector artifacts) — the orchestrator calls it once after fetching connectors to re-score every connector metric in a single pass instead of one `metric <id>` spawn per source; repo-derived checks (detectors, AST metrics) are reused from the per-dimension artifacts on disk rather than recomputed, so enrich costs a fraction of the initial pass. The post-audit patch verbs (`aggregate`, `patch-judgment`, `patch-report`, `report-context`) live in `audit_patch.ts`. `patch-judgment <dir> <verdicts.json>` applies the orchestrator's judgment verdicts to the per-dimension files and re-aggregates `audit.json` itself; `report-context <dir>` dumps the flattened authoring context (check values/hints, git window stats, tracker fetch meta) and `patch-report <dir> <blocks.json>` merges the orchestrator-authored headline/insights/recommendations into `audit.json` and emits `recommendations.md` from the same array, so the orchestrator never reads or edits a scoring artifact directly (the `audit-core`/`enrich` summary also lists `pending_judgment_checks`); the standalone `aggregate <dir>` verb (re-sum `audit.json` from the per-dimension files, preserving report blocks) is a repair tool, not part of the normal flow.
- `prevention.ts` — the prevention-coverage linkage pass: derives the per-cluster tier view (`enforced`/`instructed`/`absent`/`pending`) from the PRV check pairs, annotates covered source-dimension checks, and emits the `audit.prevention` block (audit.json only; per-dimension files stay raw). Pure over dimension objects; recomputed by both `audit-core` and `aggregate` (never preserved), which is how `pending` tiers finalize after `patch-judgment`. The PRV check records are self-describing (`cluster`/`covers_checks` stamped from standards.toml), so no standards access is needed post-audit.
- `topology.ts` — deterministic project-topology flags (file/grep heuristics) that gate `applies_when`; connector-dependent flags default absent until a connector is fetched.
- `render.ts` — deterministic JSON → Markdown/HTML renderer (single-repo + hash-routed drill-down report with org and per-repo sections); `report.md`/`report.html` are rendered from the JSON source of truth, never hand-written.
- `progress.ts` — pure progress/ETA helper (wall-clock, user-wait excluded).

The engine is bundled by `tools/ai-readiness-audit/build-engine.mjs` into `dist/cli.js` (esbuild, all imports inlined) plus `dist/grammars/*.wasm`. **`dist/` is committed and shipped** — users run the prebuilt `dist/cli.js`; they do not build. So after editing any engine `.ts`, run `npm run build:audit-engine` and commit the regenerated `dist/`. CI rebuilds and runs `git diff --exit-code` on `dist/` to flag a stale committed bundle — the job is currently `continue-on-error: true` (non-blocking until it has proven stable), so a stale `dist/` shows as a failed check without blocking the merge. The bundle is minified; `dist/`'s bulk is the ~26 MB of tree-sitter grammar `.wasm` files, which are required for multi-language complexity parsing and are intentionally shipped, not stripped.

At audit runtime `SKILL.md` orchestrates: Step 0 discovers repos (single-repo or org mode) and confirms scope with one `AskUserQuestion` whose **headless default** proceeds on the auto-discovered set (no prompt needed); Step 4 runs the single `node "$ENGINE" audit-core …` pass (no per-dimension subagents); Step 5 fills only the LLM-only slice — it fetches the reachable connector sources concurrently, re-scores them in one `enrich` pass, then patches the 13 `judgment` categories (5 source-dimension rubrics plus the 8 prevention-coverage instruction checks, which share one instruction-file corpus and ride one subagent), re-aggregates, authors the report blocks into `audit.json`, and renders both reports in one `render --format both` call. Each run writes to a fresh timestamped `context/audits/YYYY-MM-DD_HH-MM-SS/` directory — audits are independent snapshots; there is no previous-audit or delta logic. In **org mode** the per-repo audits are dispatched as concurrent `awos:repo-auditor` subagents (one per repo, `plugins/awos/agents/repo-auditor.md`), each running the full single-repo flow into its own `per-repo/<repo>/` subdir, before the org `rollup`. The engine runs under any `node` on PATH, so it requires a Node runtime present — `SKILL.md` preflights `command -v node`. **Engine-skip circuit-breaker:** under headless `claude -p`, the orchestrator model has repeatedly tried to skip `audit-core` and hand-compute the audit (the reversion that retired the old `dimension-auditor` fan-out). Three layers prevent it: `SKILL.md` Step 4 is unconditional — the `audit-core` call is the first scoring action, and there is deliberately no load-time injection or other "maybe it already ran" mechanism to cite; the engine enforces provenance — `audit-core` stamps `audit.json` (and each dimension JSON) with `engine.generated_by`, and `patch-judgment`/`render` refuse an unstamped single-repo audit while `rollup` skips unstamped per-repo audits, so a hand-assembled audit cannot become a report; and the QA harness (`tools/ai-readiness-audit/qa/`) guards compliance, retries with a corrective `--append-system-prompt`, and seeds `audit-core` itself to salvage a non-compliant run.

Run headless against a target repo: `claude -p "/awos:ai-readiness-audit" --output-format stream-json --verbose`. Progress is coarse — the deterministic scoring is one `audit-core` pass — and is emitted via `node "$ENGINE" progress <elapsed> <done> <total>` (a `pct`/`eta_seconds` line, also a stream-json line in headless mode); the always-available fallback is counting completed `.json` artifacts in `context/audits/YYYY-MM-DD_HH-MM-SS/` against the total.

### Running the engine tests

The engine has its own test layer (`plugins/awos/skills/ai-readiness-audit/**/*.test.ts`), run with Node's `node:test` + `tsx`. The files split by intent: the skill's `tests/` directory holds the structural suites (one per layer/verb), while `*.test.ts` files co-located with the modules (skill root, `detectors/`, `metrics/`) are issue-fix regression tests pinned to specific bugs. These need dev dependencies, so `npm ci` first (the markdown/installer layers have no deps, the engine layer does):

```sh
npm ci                 # installs tsx, esbuild, typescript, etc.
npm run build:audit-engine   # regenerate dist/ (required if any engine .ts changed)
npm run test:audit-engine    # node --import tsx --test over the engine test files
npm test               # full suite: markdown/installer layers + test:audit-engine
```

These commands assume `node`/`npm` resolve to a real Node toolchain (as on CI and a fresh clone), since the engine layer relies on `node:test`.

## The Better Plugin (experimental)

`plugins/better/` holds higher-rigor forks of core commands, which adopters run on real specs before a fork replaces its core counterpart. It holds one command and one skill. The command is `/better:implement` (`plugins/better/commands/implement.md`), which takes an agreed spec to verified completion in one run. It splits the technical spec into vertical slices of units, assigns an agent per unit by introspecting the `Agent` tool's description block, writes `run.md` in the spec directory as its checkpoint before anything runs and before its one question (the staffing gap, defaulting to `general-purpose`), delegates each unit by path (document paths plus the unit's `run.md` block verbatim, never a re-authored brief), spot-checks every subagent report as a claim, and checks each unit's acceptance criteria as it completes with `[x]` / `[ ]` / `[?]` marks and evidence — `[x]` only for behaviour observed in the running application, never for a passing test, a code reading, or an observation made with the application stubbed or patched; observation runs through a browser or client the run starts itself, never the user's screen or windows, so a desktop-only behaviour such as a native tooltip stays `[?]` with steps for a person. The run is built to finish unattended: a subagent solves execution problems itself and returns only agreement gaps, building on the reading the agreement best supports, which the run carries as a `[?]` until the user confirms it in one batch at the end; a failed unit is retried once with its failure in the brief, and only a second failure stops the run. Before anything runs the command records a baseline (branch, dirty paths, tests already failing), branches off the default branch to `awos/<spec>`, and commits each finished slice by path with only the run's own changes — the one change the orchestrator makes to the repository itself. Verification is the loop's exit criterion: after the last unit the whole is checked against the agreement (every criterion, Out-of-Scope, the tech spec's decisions and recorded assumptions); a criterion the orchestrator could not observe gets a verification unit (a subagent writes and runs the proving check) before it may stay `[?]`, a failed criterion becomes one rework unit, a second failure goes to the user, and the remaining `[?]` criteria go to the user as one multi-select checklist with the steps to check each; when every criterion is `[x]` both documents move to `Completed` and the report prints the `/awos:architecture` or `/awos:product` prompt to run if the product documents drifted. The split is internal — there is no plan review — and under `AWOS_UNATTENDED` every question falls back to its default and an open item leaves the run `blocked` and resumable. The orchestrator never edits code itself; preserve this contract when editing the prompt. The report's first line, `Implementation run complete.`, is the join key the profiler plugin reads, so `/profiler:implement` profiles its runs unchanged. Core commands are untouched by design. Its version line is independent of the awos plugin's and moves as **three** files together — its marketplace entry, `plugins/better/.claude-plugin/plugin.json`, and the `EXPECTED_BETTER_PLUGIN_VERSION` pin in `tests/lint-prompts.test.js`.

The skill is `/better:configure-local-interaction` (`plugins/better/skills/configure-local-interaction/SKILL.md`), which gives agents a way to run a project and poke it. It writes `context/interaction/instance` in the user's project, a shell script with four verbs: `up` starts an instance that belongs to the checkout it is run from and prints one JSON description to stdout (instance name, root, a `shell` prefix, and per surface a `url`, a `run` prefix or a `path`, plus `sign_in`), `reset` returns the data to the known state, `info` describes the running instance, and `down` stops it. Worktrees are the case the contract is built for: the instance name is derived from the checkout's absolute path, ports are picked free at `up` and kept in the git-ignored `context/interaction/.state/`, and data belongs to the instance, so two worktrees never share a port or a database, while images and installed packages are shared. A worktree can be deleted without `down` — the host removes its own worktrees — so every resource of an instance is marked with the project and its checkout path, and `up` starts by removing the instances of the project whose checkout is gone, and only those; a checkout is there when its path holds a `.git` entry, since a mount can keep the empty directory of a removed worktree alive. The known state is built once and saved as a snapshot; `reset` restores it and never regenerates, and the script changes no tracked file. Next to the script the skill writes `context/interaction/interaction.md`, the record of the surfaces, the test commands and the limits (`## Status: configured` or `none`; nothing that differs between instances is written in it), and one pointer section, `## Running the project locally`, in the project's root `CLAUDE.md`. Every line is proven by running it, including a fingerprint comparison around `reset`, a collision check with the port held busy, and an orphan check with a stand-in instance whose checkout path is an empty directory. On a repository that already has the files the skill runs the script unchanged first and amends it only for a failing proof step or drift, keeping the verbs, the description keys and the instance naming; an instance already up for the checkout is asked about before it is reset. Invoking the skill is the go-ahead to start a local instance, so it has no consent question. No command invokes the skill or reads its files; it needs no AWOS core installation. Whether a generated script actually isolates worktrees is a behavioral contract with no automated layer: verify it by hand in a scratch project with a second worktree.

## The Profiler Plugin

`plugins/profiler/` adds `/profiler:implement`, a skill that explains where an `/awos:implement` run spent its wall-clock. All numbers come from `plugins/profiler/scripts/profile-implement.mjs`, a no-dependency Node script over the Claude Code session transcripts (`~/.claude/projects/<slug>/<session>.jsonl` plus `<session>/subagents/agent-*.jsonl` and their `.meta.json`); the skill runs it, reads the Markdown report, and diagnoses. Three verbs: `sessions`, `report` (buckets, rates, long gaps classified active-versus-inactive by scanning every transcript on the machine, hangs, effort leaks, delegation chains, per-agent table with peak and final context, compactions, optional `--json`), and `watch` (polls and prints `DONE` / `STALL` / `EMPTY` / `IDLE` / `SUMMARY` / `RUN ENDED` lines for the `Monitor` tool, exiting when the orchestrator's completion line appears). Measurement rules worth knowing before editing: a run starts at `/awos:implement` and ends at the orchestrator's completion line (matched at the start of a line and tolerant of paraphrase such as "All 50 tasks complete (100%)", or the closing pointer to `/awos:verify` that implement.md gives only when every task is done) or at the next plugin command (`/awos:…`, `/better:…`, `/profiler:…`); other user prompts (answers, `continue`, built-ins such as `/login`) stay inside the run as interventions with their wait time, while teammate messages, host usage-limit notices and echoed command output are not user prompts at all; a run with neither boundary is live only while some transcript in it was written within the last 30 minutes, and otherwise ends at its last activity rather than at "now"; turns dedupe by `message.id` with each usage field (output tokens and the three input fields that sum to the context) as the max seen, because streaming writes several partial lines per turn; compactions come only from `compact_boundary` lines, never from a drop in context, and each is marked "after a pause" when 5+ minutes passed from the agent's previous model turn to the start of the compaction (a tool result or user prompt does not end the pause, since the prompt cache ages from the last request) and "during work" otherwise, and the report lists only the during-work ones as findings (the after-pause ones get one line, and no count is given as a measure); thinking text is redacted, so thinking share counts turns carrying a thinking block; gaps over 30 minutes are idle except a wait on a tool result, which is a hang unless nothing on the machine was active; test commands get a 20-minute hang threshold, everything else 10. For a `/better:implement` run the report adds a `### Units` section after `### Agents`: it reads the run's `run.md` (the first `context/spec/<dir>/run.md` path in the run's main-transcript lines, resolved against the session's first recorded cwd, or `--run-md <path>`) for `Status`, the `### Unit N.M` headings (work `N.M`, verification `N.Vk`, rework `N.Rk`, first heading wins on a duplicate) and their `Agent:` / `State:` / `Committed:` / `Rework-of:` lines, and matches each top-level subagent to a unit by its description ("Unit 2.1 …", "Verify §2.1 …", "Rework §2.1 …", same-criterion units in document order; more subagents per unit are attempts); `run.md` gives no time, so a unit's time is its attempts' active wall-clock from the transcripts, and the orchestrator's own model and tool time from each attempt's end to the next top-level subagent's start or end is the unit's "Orchestrator after" (spot-check, observing the criteria, commit), with the stretches before the first and after the last subagent reported apart; a wait on a foreground `Agent` call is subagent time, not orchestrator tool time; a built-in command such as `/login` is a `system` `local_command` line and counts as a prompt inside the run, while the host's reply to a mistyped command is not a prompt; and an `/awos:implement` run or an unreadable `run.md` is one skip line. The transcript format is undocumented, so `tests/profiler-script.test.js` runs the script against a synthetic session in the real on-disk shape and a drift fails loudly. The profiler observes only: it never kills a process or stops an agent. Its version line moves as three files, `plugins/profiler/.claude-plugin/plugin.json`, its marketplace entry, and the `EXPECTED_PROFILER_PLUGIN_VERSION` pin in `tests/lint-prompts.test.js`.

## Conventions

- Framework files are markdown. Treat them as prompts: clarity, structure, and explicit role/task/process sections matter more than terseness.
- Templates use `[bracketed placeholders]` for sections users fill in.
- Spec directories are numbered (`001-feature-name/`) to enforce ordering.
- Prettier config: single quotes, semicolons, 80-col, 2-space, LF endings, `es5` trailing commas. CI fails on format drift.
- PR labels (`major` / `minor` / `patch`) drive automated release version bumps via release-drafter; defaulting to `patch` when unlabeled.

## Editing Prompts

Files under `commands/`, `claude/commands/`, `plugins/`, and `templates/agent-template.md` are prompts. Re-read Anthropic's guidance before any large rewrite — it changes:

- <https://code.claude.com/docs/en/best-practices>
- <https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices>
- <https://code.claude.com/docs/en/slash-commands>
- <https://code.claude.com/docs/en/sub-agents>

Non-obvious rules for this repo:

- **Dial back aggressive emphasis.** Opus 4.6+ overtriggers on `CRITICAL` / `YOU MUST` / `STRICTLY PROHIBITED`. Use plain declarative sentences; reserve one bold-emphasis rule per file for the one most likely to be ignored.
- **Use `Agent`, not `Task`,** when naming the delegation tool. `Task(...)` aliases still work but the tool was renamed in Claude Code v2.1.63.
- **Both project-local and plugin-provided agents surface in the `Agent` tool's description block at runtime.** Project-local agents come from `.claude/agents/*.md`; plugin-provided ones are recognized by the `plugin-name:` prefix on `subagent_type` (e.g. `python-development:python-pro`). For commands that only need to know what specialists exist and what each covers (e.g. `commands/tasks.md`, `commands/tech.md`), introspect the description block — no tool calls needed, no asymmetry between the two kinds. Read `.claude/agents/*.md` directly only when the command actually consumes the file contents beyond `name` + `description` — e.g. `commands/hire.md`, which reads `skills:` arrays to build its coverage table and appends to them when installing new skills.
- **Don't gratuitously name "Claude Code" inside prompts.** The host is already implied by paths (`.claude/agents/*.md`), conventions (the `plugin-name:` prefix on `subagent_type`), and tool names (`Agent` / `Read` / `Glob`). Explicit "loaded by Claude Code" / "in Claude Code" attributions in the prompt body almost always just trim.
- **Prefer the built-in `Explore` and `Plan` subagents** for read-heavy context-gathering. Don't have an orchestrator command read the whole codebase in its own context.
- **Skip ceremonial preambles** like "Great!", "I will now…", "All done!" — modern models trim them naturally and AWOS prompts shouldn't fight that.
- **`AskUserQuestion` belongs in core `commands/*.md`** under an `# INTERACTION` section. AWOS targets Claude Code only, so the tool is a framework default rather than a host-specific customization — don't duplicate it into the `claude/commands/*.md` wrappers.
- **Prefer `AskUserQuestion` over plain prose for every fixed-choice ask, not just the interview.** The `# INTERACTION` bullet ("instead of plain text or numbered lists") states the rule, but it's easy to break in the `PROCESS` body: "list the spec directories and ask the user to choose" is a numbered-list question wearing prose, and a proceed/stop or keep/drop/merge decision is a two-to-three-option `AskUserQuestion`, not a sentence. `commands/tasks.md` is the reference — its post-write staffing-gap ask is a genuine multi-option `AskUserQuestion` call. Reserve plain prose for interactions with no discrete options to enumerate: a hard stop with a single next action, a non-blocking recommendation the command then proceeds past, or open-ended "review this and tell me what to change".
- **Do not hard-wrap markdown prose at 80 columns.** Let paragraphs and list items flow as a single line per logical unit. Markdown renderers reflow soft-wrapped text, and 80-col wrapping inflates diffs when prose is edited. Wrapping is fine only where the line is semantically a single token (a URL, a code identifier) or inside a fenced block whose literal line breaks matter.
