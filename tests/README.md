# AWOS test suite

A safety net that catches structural regressions in AWOS prompts and installer behavior at PR time. Three layers live in this directory and are built on Node's `node:test` built-in with **zero npm dependencies**; `npm test` also runs the audit engine's TypeScript layer (`plugins/awos/skills/ai-readiness-audit/**/*.test.ts`, needs `npm ci` for `tsx`), described in the root `CLAUDE.md`. Runs identically under `node --test` (CI primary) and `bun test` (local cross-runtime sanity).

## Why this exists

AWOS distributes markdown prompts that users install into their projects. Prompts and the installer share several silent contracts — task markers, file paths, frontmatter fields, dimension DAGs, copy semantics — and a typo or rename in one prompt can break a downstream user's `/awos:implement` run a week later, with no PR-time signal. This suite asserts those contracts so future prompt edits get caught before they ship.

What it does **not** do: validate prompt _behavior_ (does the LLM actually do the right thing when run?). That requires an LLM in the loop and an API budget; we rely on the scratch-project smoke test described in the root `CLAUDE.md` for that.

## Running the suite

```sh
# Primary path (Node 22+, what CI runs)
npm test

# Per-layer
npm run test:lint        # Layer 1
npm run test:installer   # Layer 2
npm run test:fixtures    # Layer 3

# Local cross-runtime sanity check
bun test tests/
```

CI runs `npm test` under Node 22 in `.github/workflows/quality-check.yml` (non-blocking initially; flip to required after two consecutive green PR runs).

## Layout

```
tests/
├── README.md                       # this file
├── lint-prompts.test.js            # Layer 1: static prompt linter
├── render-spec.test.js             # Layer 1: scripts/render-spec.mjs contracts
├── profiler-script.test.js         # Layer 1: plugins/profiler script against a synthetic session
├── evals-script.test.js            # Layer 1: plugins/evals script against a synthetic git repository
├── config/
│   └── wrapper-schema.json         # which wrapper frontmatter fields are required
├── installer/                      # Layer 2: installer unit tests
│   ├── configurators.test.js
│   ├── file-copier.test.js
│   ├── migration-runner.test.js
│   ├── pattern-matcher.test.js
│   ├── prompt.test.js
│   └── setup-orchestrator.test.js
├── fixtures.test.js                # Layer 3: harness for example projects
├── fixtures/                       # Layer 3: example projects
│   ├── fresh-project/
│   ├── existing-awos-v0/
│   ├── customized-wrapper/
│   ├── mid-workflow/
│   ├── pre-migration-v1/
│   └── pre-migration-v2/
└── helpers/
    ├── frontmatter.js              # minimal YAML-frontmatter parser, no deps
    ├── manifest.js                 # load + assert fixture manifests
    └── temp-project.js             # mkdtemp / copyTree / silenced helpers
```

## Layer 1 — Static prompt linter

`tests/lint-prompts.test.js`. Reads markdown across `commands/`, `claude/commands/`, `templates/`, and `plugins/awos/skills/ai-readiness-audit/dimensions/` and asserts:

- **Wrapper symmetry.** Every `claude/commands/<name>.md` has a matching `commands/<name>.md`.
- **Wrapper include line.** Each wrapper contains either `@.awos/commands/<name>.md` (preferred) or the legacy `Refer to the instructions located in this file: .awos/commands/<name>.md`. Output logs the count of each form so the migration to `@`-import is visible.
- **Wrapper frontmatter schema.** Required keys defined in `tests/config/wrapper-schema.json`. Tighten this file (don't edit the test) when new wrapper-frontmatter contracts are added.
- **Wrapper description matches root.** Drift between a wrapper's `description` and the corresponding root command's `description` fails the suite — the slash-command palette shows the wrapper's text, so it has to stay in sync with the canonical one.
- **Agent marker preservation.** `commands/tasks.md` (writer) and `commands/implement.md` (reader) both contain the literal `**[Agent: ` marker token — this is how the orchestrator extracts each task's specialist assignment.
- **XML scope, investigate, skills, and completion-evidence snippets.** `commands/implement.md` contains `<scope_discipline>` (don't over-engineer), `<investigate_before_answering>` (don't hallucinate), `<use_available_skills>` (apply matching project/user/plugin skills), and `<completion_evidence>` (completion claims cite fresh command output; a test the subagent writes is proven with RED validation). The first three pass into the delegated subagent prompt verbatim; `<completion_evidence>` is tailored per task — evidence requirement always, RED validation instantiated concretely only when the task writes a test.
- **Verification-before-completion reflex.** `templates/agent-template.md` and `commands/implement.md` both carry the evidence-cited completion rule and the RED-validation fail-first test proof — the template for every hired specialist, and the `<completion_evidence>` block `implement.md` builds for each delegated subagent — with the vocabulary joined to the literal "RED validation" wording in `commands/tasks.md`'s testing slice and to the sanctioned evidence forms named in `commands/verify.md` (browser-automation + screenshots to `docs/screenshots/` for UI; curl/shell/log/database/MCP otherwise). `agent-template.md` makes the tests opt-out explicit (evidence stays required in another form; RED validation goes inert). The block is tailored per delegation (see the snippet bullet above) and honors `<!-- skip-tests: true -->` by dropping the RED-validation instruction while keeping the evidence requirement.
- **`Agent()` invocation example.** `commands/implement.md` and `commands/tech.md` both show an explicit `Agent(subagent_type=..., ...)` call so the delegation step is concrete, not just described.
- **`INTERACTION` section in every core command.** Every `commands/*.md` declares its own `# INTERACTION` section that names `AskUserQuestion`. Wrappers must _not_ duplicate that rule — AWOS targets Claude Code only, so the tool is a framework default, not host-specific customization.
- **Subagent discovery (filesystem + plugins).** `commands/hire.md`, `commands/tasks.md`, `commands/tech.md`, `commands/architecture.md`, and `commands/implement.md` reference both `.claude/agents/` (project-local, parsed via frontmatter) _and_ the `Agent` tool's description block (plugin-provided agents, recognized by the `plugin-name:` prefix on `subagent_type`). `hire.md` is the one prompt that reads agent files beyond `name` + `description` — it parses `skills:` frontmatter for its coverage table; the others introspect only.
- **`agent-template.md` cues skills application.** The body of `templates/agent-template.md` instructs spawned agents to apply the skills listed in their frontmatter — without this, `/awos:hire`'s skill-attachment work is inert at run time.
- **`context/product/hired-agents.md` rename pinned.** The `/awos:hire`-owned coverage report is referenced at its post-rename path; no prompt still references the legacy `context/product/agents.md`.
- **Slash-command cross-references.** Every `/awos:<word>` mentioned in any prompt resolves to a real `commands/<word>.md` (or the plugin path for `/awos:ai-readiness-audit`).
- **Dimension DAG.** Every dimension under `plugins/awos/skills/ai-readiness-audit/dimensions/*.md` has required frontmatter, `name` matches its filename, severity is in the allowed set, `depends-on` entries resolve to real dimension names, and the graph topologically sorts (no cycles).
- **`context/...` path consistency.** The canonical `context/...` paths appear in the prompts that must reference them. The lint does not build a reader/writer map — a path read by two prompts and written by none (today: the compatibility read of a user-owned `context/product/roadmap.md`) passes by design.
- **`setup-config.js` ↔ source-tree consistency.** Every `copyOperation.source` directory exists; every top-level source directory matching `^(commands|templates|scripts|claude)/` is referenced by exactly one `copyOperation`. `claude/agents` must install under `.claude/agents/awos/` with `preserveOnUpdate`.
- **`/better:implement` contracts.** `plugins/better/commands/implement.md` must write `run.md` before its one staffing-gap question (defaulting to `general-purpose`), resume from an existing `run.md` rather than re-splitting, delegate by path and verbatim with all seven guardrail blocks, treat a subagent's report as a claim, carry the `[x]` / `[ ]` / `[?]` marks with `[x]` only for behaviour observed in the running application (a passing test, a code reading or a stubbed observation leaves `[?]`, in Step 4.4 and in Step 5's verification units; observation never captures or inspects the user's screen, so a desktop-only behaviour stays `[?]` for a person), the Out-of-Scope and recorded-assumptions checks, one rework unit per failed criterion, `Status: Completed` and `Status: blocked`, print the product-drift command instead of editing the product documents, and open its report with `Implementation run complete.` — the line `plugins/profiler/scripts/profile-implement.mjs` matches.
- **Evals plugin wiring.** `plugins/evals/scripts/ci.mjs` must call only verbs `evals.mjs` implements, end the eval at the generated document, run the `evals:grader` agent with only the document path and the question, run each spec command with the permission flags `setup` printed and `--strict-mcp-config`, score before against fail and after against pass, and add a rule only after that proof. The grader has the `Read` tool only. The plugin has no skills.
- **Lessons file.** `context/product/lessons.md` has one path and two section headings that `plugins/evals/scripts/evals.mjs` (the writer), `commands/spec.md` (reads `## Functional spec`) and `commands/tech.md` (reads `## Technical spec`) must agree on; both commands must leave out a rule the feature does not fall under.
- **Plugin version pins.** `EXPECTED_PLUGIN_VERSION` (awos), `EXPECTED_BETTER_PLUGIN_VERSION` (better), `EXPECTED_PROFILER_PLUGIN_VERSION` (profiler) and `EXPECTED_EVALS_PLUGIN_VERSION` (evals) each equal their `plugin.json` and marketplace entry — a version moves as three files in one commit.
- **`/awos:spec` research-backed contracts.** `commands/spec.md` must dispatch the research fan-out as parallel `Agent` calls in one message, write `research-notes.md` before the spec, ask nothing during synthesis, offer sources discovery with a skip, dispatch the blind verifier exactly once with only the spec path, run the installed renderer non-fatally, and treat the artifact publish as withheld consent. The verifier dispatch must match the `name:` in `claude/agents/spec-verifier.md`, and that agent must stay `tools: Read`.
- **`/awos:tech` hire step.** `commands/tech.md` Step 5 must sort each gap into an extension of an installed agent or a new role, search the registry once per technology, ask consent with **Install** / **Install the registry agent instead** / **Skip**, then install, in that order and after the Step 4 write; keep the pre-filled `/awos:hire cover [directory-name]` fallback; name `AWOS_UNATTENDED`; report unmet searches; write a new container from the template with its placeholders filled and nothing more, even without skills; never use `expert` in a role name; append covered technologies to an extended agent's description; never offer hooks or MCP servers; and patch `hired-agents.md`.

Cost: ~30 ms. Catches roughly 80 % of structural regressions on its own.

## Layer 2 — Installer unit tests

`tests/installer/*.test.js`. Exercises `src/services/file-copier.js`, `src/migrations/runner.js`, and `src/core/setup-orchestrator.js` against `fs.mkdtemp()` temp directories. Only Node built-ins, only public exports of the installer modules — no monkey-patching.

- **`file-copier.test.js`**
  - Fresh install lands every source file at its declared destination.
  - Synthetic `commands/synth-test.md` is auto-discovered (validates "no `setup-config.js` edit needed when adding files inside an existing tree").
  - Wrapper preservation pinned: existing `.claude/commands/awos/*.md` are left untouched under the non-interactive default, new wrappers still install, `--overwrite` forces a fresh sync.
  - Dry-run honesty: `dryRun: true` produces zero filesystem changes.
- **`migration-runner.test.js`**
  - Migration 001 is idempotent (run twice, second run is a no-op); `skip_if_any` leaves already-migrated state alone.
  - Migration 003 (roadmap shutdown) end-to-end: the local body becomes the removal notice (wrapper-only, body-only, and template-only footprints), the template is deleted, a wrapper byte-identical to any shipped 1.x version is rewritten (`replace_content` + `if_sha256`) while a customized one is preserved, and the `notice` is returned once and never on a rerun.
  - `replace_content` contracts: replace-only unless `create_if` authorizes a create; already-current content is a skip, so a version-marker-reset rerun reports zero applied; atomic temp-and-rename write; a dangling symlink at the target is replaced, not written through.
  - One `lstat` probe policy for preconditions and operations; missing `from`/`file`/`content` fields throw clean authoring errors.
  - Optional migrations, pinned with synthetic migrations via the injectable `migrationsDir`: a failure followed only by optional migrations warns and defers them all; a failure with a required migration queued behind it aborts the run.
  - Migration version meta-test: every JSON under `src/migrations/` has a unique version, no gaps, no duplicates; version assertions derive the expected number from the shipped files.
  - Dry-run does not touch disk.
- **`setup-orchestrator.test.js`**
  - End-to-end `runSetup({ workingDir, packageRoot })` against a temp dir completes without throwing.
  - Re-running on an existing install is idempotent on the on-disk side.

Cost: ~50 ms.

## Layer 3 — Example fixture projects

`tests/fixtures.test.js` is a harness that runs once per directory under `tests/fixtures/`. For each fixture:

1. Make a fresh `fs.mkdtemp()` temp dir.
2. If the fixture has a `before/` subtree, copy it into the temp dir.
3. Run the real installer (`runSetup({ workingDir, packageRoot: repoRoot })`).
4. Load `expected-after.json` and assert the resulting tree matches the manifest.

Each `expected-after.json` lists files with one or more of: `{ exists, sha256, contains, notContains, unchanged, changed }` (`changed` = exists and differs from `before/` — proof a step ran where bare existence would be tautological). Files not listed are not asserted — fixtures are deliberately selective.

Currently shipped fixtures:

| Fixture               | Scenario                                                    | What it pins down                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `fresh-project/`      | Empty project                                               | Full install layout: `.awos/commands/`, `.awos/scripts/render-spec.mjs`, `.claude/commands/awos/`, `.claude/agents/awos/spec-verifier.md`, `context/`, `.awos/.migration-version`                                                                                                                                                                                                                                                                                  |
| `existing-awos-v0/`   | Stale `.awos/commands/architecture.md` from a prior install | Framework internals always get the latest content (overwritten)                                                                                                                                                                                                                                                                                                                                                                                                    |
| `customized-wrapper/` | User-customized `.claude/commands/awos/architecture.md`     | Pins wrapper preservation under the non-interactive default: existing wrappers untouched, new wrappers still installed                                                                                                                                                                                                                                                                                                                                             |
| `mid-workflow/`       | Populated `context/spec/001-test-feature/*.md`              | Installer never touches user spec work                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `pre-migration-v1/`   | `.claude/agents/python-expert.md` at the pre-v1 path        | Migrations 001 + 002 land cleanly (old path empty, migrated subdir gone) and the version file exists — its exact number is asserted in `migration-runner.test.js`                                                                                                                                                                                                                                                                                                  |
| `pre-migration-v2/`   | Full pre-2.0 roadmap/hire footprint at migration version 2  | Graceful shutdown end-to-end for roadmap: migration 003 replaces the local command body with the removal notice and deletes the orphaned template, while the wrapper and the user roadmap stay byte-identical. Hire is current again, so its stale 1.x body and agent-template are overwritten by the copy step while the customized hire wrapper and the full `.mcp.json` (awos-recruitment entry already present) stay untouched; current commands still install |

Adding a new fixture: create `tests/fixtures/<name>/`, optionally with a `before/` subtree, plus an `expected-after.json` manifest. The harness picks it up automatically.

Cost: ~65 ms for all six.

## Behavioral checks are manual

Static lint catches "prompt mentions X"; only running the real LLM catches "Claude actually did X". `npm test` has no automated layer for that second class. The one exception is `/awos:ai-readiness-audit`: the opt-in harness in `tools/ai-readiness-audit/qa/` (`npm run audit:test`) runs the real command and checks its transcript and artifacts. Verify any other prompt behavior by running the command against a separate scratch project (see "Testing prompt changes" in `CONTRIBUTING.md`) and note the run in the PR.

## Adding tests for new contracts

The rule (also in the root `CLAUDE.md`): **any PR that introduces a new structural contract must ship its test in the same PR.**

- New wrapper frontmatter key → add it to `tests/config/wrapper-schema.json`.
- New required marker in a prompt → add a `test('marker preserved', …)` to `tests/lint-prompts.test.js`.
- New migration in `src/migrations/` → add an idempotency + skip-semantics test to `tests/installer/migration-runner.test.js`. If user wrappers or agents are rewritten, add a fixture under `tests/fixtures/` that exercises a representative pre-migration tree.
- New copy operation in `src/config/setup-config.js` → the consistency check in Layer 1 will fail unless the matching source directory exists; the fixture suite picks up the new destination automatically once any fixture asserts a file under it.
- New audit dimension → Layer 1's DAG check picks it up automatically; just make sure the frontmatter is complete.

## Constraints (don't break these)

- **No npm dependencies.** AWOS's installer is dep-free for cross-runtime portability. Tests inherit that constraint.
- **Cross-runtime compatible.** Same files must run under both `node --test` and `bun test`. Avoid Node-only APIs Bun lacks.
- **Tests assert today's code as truth.** If a test fails after a code change you didn't intend to make, fix the code, not the test. If you intentionally changed a contract, update the test in the same commit and explain why in the message.
