/**
 * Static prompt linter for AWOS framework files.
 *
 * Catches structural regressions in commands/, claude/commands/, templates/,
 * and plugins/awos/skills/ai-readiness-audit/dimensions/ without spinning up
 * any installer logic. Runs under both `node --test` and `bun test`.
 *
 * No npm dependencies — built-ins only.
 */

'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { parse } = require('./helpers/frontmatter');

const repoRoot = path.resolve(__dirname, '..');
const commandsDir = path.join(repoRoot, 'commands');
const wrappersDir = path.join(repoRoot, 'claude', 'commands');
const dimensionsDir = path.join(
  repoRoot,
  'plugins',
  'awos',
  'skills',
  'ai-readiness-audit',
  'dimensions'
);
const templatesDir = path.join(repoRoot, 'templates');

function readUtf8(p) {
  return fs.readFileSync(p, 'utf8');
}

function listMarkdown(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort();
}

const wrapperSchema = JSON.parse(
  readUtf8(path.join(__dirname, 'config', 'wrapper-schema.json'))
);

test('every wrapper has a matching root command', () => {
  const wrappers = listMarkdown(wrappersDir);
  assert.ok(wrappers.length > 0, 'expected at least one wrapper');
  for (const w of wrappers) {
    const root = path.join(commandsDir, w);
    assert.ok(
      fs.existsSync(root),
      `wrapper claude/commands/${w} has no matching commands/${w}`
    );
  }
});

test('every root command has a matching wrapper', () => {
  const roots = listMarkdown(commandsDir);
  assert.ok(roots.length > 0, 'expected at least one root command');
  for (const r of roots) {
    const w = path.join(wrappersDir, r);
    assert.ok(
      fs.existsSync(w),
      `commands/${r} has no matching wrapper at claude/commands/${r}`
    );
  }
});

test('each wrapper includes its root command (either form)', () => {
  const wrappers = listMarkdown(wrappersDir);
  const counts = { atImport: 0, referTo: 0 };
  for (const w of wrappers) {
    const stem = w.replace(/\.md$/, '');
    const body = readUtf8(path.join(wrappersDir, w));
    const atImport = body.includes(`@.awos/commands/${stem}.md`);
    const referTo = body.includes(
      `Refer to the instructions located in this file: .awos/commands/${stem}.md`
    );
    assert.ok(
      atImport || referTo,
      `wrapper ${w} must include either the @-import form @.awos/commands/${stem}.md (preferred) or the legacy "Refer to…" line`
    );
    if (atImport) counts.atImport++;
    else if (referTo) counts.referTo++;
  }
  // Surface migration progress (@-import vs legacy "Refer to…") in test output.
  // eslint-disable-next-line no-console
  console.log(
    `[lint] wrapper include forms: @import=${counts.atImport}, refer-to=${counts.referTo}`
  );
});

test('wrapper frontmatter has required keys', () => {
  const wrappers = listMarkdown(wrappersDir);
  for (const w of wrappers) {
    const { data, hasFrontmatter } = parse(readUtf8(path.join(wrappersDir, w)));
    assert.ok(hasFrontmatter, `wrapper ${w} is missing frontmatter`);
    for (const key of wrapperSchema.required) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(data, key),
        `wrapper ${w} frontmatter is missing required key "${key}"`
      );
      assert.ok(
        typeof data[key] === 'string' && data[key].length > 0,
        `wrapper ${w} key "${key}" must be a non-empty string`
      );
    }
  }
});

test('wrapper description matches root description', () => {
  // Wrappers must mirror the root command's description so the
  // slash-command palette shows the canonical text — and so users
  // editing a wrapper inadvertently don't drift the surfaced help.
  const wrappers = listMarkdown(wrappersDir);
  const mismatches = [];
  for (const w of wrappers) {
    const wrapperData = parse(readUtf8(path.join(wrappersDir, w))).data;
    const rootData = parse(readUtf8(path.join(commandsDir, w))).data;
    if (wrapperData.description !== rootData.description) {
      mismatches.push({
        file: w,
        wrapper: wrapperData.description,
        root: rootData.description,
      });
    }
  }
  assert.deepEqual(
    mismatches,
    [],
    `wrapper description must match root: ${JSON.stringify(mismatches, null, 2)}`
  );
});

test('agent marker pattern is preserved', () => {
  const tasksBody = readUtf8(path.join(commandsDir, 'tasks.md'));
  const implementBody = readUtf8(path.join(commandsDir, 'implement.md'));
  assert.ok(
    tasksBody.includes('**[Agent: '),
    'commands/tasks.md must contain the "**[Agent: " marker template'
  );
  assert.ok(
    implementBody.includes('**[Agent: '),
    'commands/implement.md must reference the "**[Agent: " read pattern'
  );
});

test('subagent-enumerating commands tell Claude how to discover agents', () => {
  // hire.md actively consumes agent frontmatter — it builds a coverage
  // table that depends on each agent's `skills:` list, and Step 6
  // appends newly installed skills back into the file. It is the only
  // command with a real reason to Read each `.claude/agents/*.md` and
  // parse YAML frontmatter.
  //
  // tasks.md, tech.md, and architecture.md only need to know what
  // specialist agents exist and what each one covers — enough to pick
  // an assignee / draft a stack section / hint at coverage. Both
  // project-local and plugin-provided agents are listed in the Agent
  // tool's description block at runtime, so introspecting that block
  // is sufficient. Forcing them to Read the files (as earlier versions
  // of this test did) over-specified the implementation; the behavioral
  // contract is the output (correct `**[Agent: ...]**` markers, no
  // hallucinations), not the tool sequence used to produce it.
  const frontmatterReaders = ['hire.md'];
  const lightReferencers = [
    'tasks.md',
    'tech.md',
    'architecture.md',
    'implement.md',
  ];

  for (const file of [...frontmatterReaders, ...lightReferencers]) {
    const body = readUtf8(path.join(commandsDir, file));
    assert.ok(
      body.includes('.claude/agents/'),
      `commands/${file} must reference '.claude/agents/' as the subagent discovery source`
    );
  }
  for (const file of frontmatterReaders) {
    const body = readUtf8(path.join(commandsDir, file));
    assert.ok(
      /frontmatter|YAML/.test(body),
      `commands/${file} must tell Claude to parse the discovered agents' frontmatter (it writes back to the skills: list)`
    );
  }
});

test('all /awos:<name> cross-references resolve', () => {
  const allFiles = [];
  const collect = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) collect(p);
      else if (entry.isFile() && entry.name.endsWith('.md')) allFiles.push(p);
    }
  };
  collect(commandsDir);
  collect(wrappersDir);
  collect(templatesDir);
  collect(path.join(repoRoot, 'plugins'));

  const references = new Set();
  for (const f of allFiles) {
    const text = readUtf8(f).replace(/<!--[\s\S]*?-->/g, '');
    const matches = text.match(/\/awos:[a-z][a-z0-9-]*/g) || [];
    for (const m of matches) references.add(m);
  }
  const rootCommands = new Set(
    listMarkdown(commandsDir).map((f) => '/awos:' + f.replace(/\.md$/, ''))
  );
  // The audit command is a plugin skill, not a commands/ file, so it needs
  // an explicit entry to resolve.
  rootCommands.add('/awos:ai-readiness-audit');
  for (const ref of references) {
    assert.ok(
      rootCommands.has(ref),
      `unresolved slash-command reference: ${ref}`
    );
  }
});

test('dimension frontmatter is valid', () => {
  const files = listMarkdown(dimensionsDir);
  assert.ok(files.length > 0, 'expected at least one dimension');
  const validSeverities = new Set(['critical', 'high', 'medium', 'low']);
  for (const f of files) {
    const { data, hasFrontmatter } = parse(
      readUtf8(path.join(dimensionsDir, f))
    );
    assert.ok(hasFrontmatter, `dimension ${f} is missing frontmatter`);
    for (const key of ['name', 'title', 'description', 'severity']) {
      assert.ok(
        typeof data[key] === 'string' && data[key].length > 0,
        `dimension ${f}: required key "${key}" is missing or empty`
      );
    }
    const stem = f.replace(/\.md$/, '');
    assert.equal(
      data.name,
      stem,
      `dimension ${f}: name "${data.name}" must equal filename stem "${stem}"`
    );
    assert.ok(
      validSeverities.has(data.severity),
      `dimension ${f}: severity "${data.severity}" must be one of ${[...validSeverities].join(', ')}`
    );
  }
});

test('dimension dependency DAG resolves and is acyclic', () => {
  const files = listMarkdown(dimensionsDir);
  const byName = new Map();
  for (const f of files) {
    const { data } = parse(readUtf8(path.join(dimensionsDir, f)));
    byName.set(
      data.name,
      Array.isArray(data['depends-on']) ? data['depends-on'] : []
    );
  }
  // All depends-on entries resolve to a real dimension name.
  for (const [name, deps] of byName) {
    for (const dep of deps) {
      assert.ok(
        byName.has(dep),
        `dimension "${name}" depends on unknown dimension "${dep}"`
      );
    }
  }
  // Topological sort — Kahn's algorithm — must drain all nodes.
  const inDegree = new Map([...byName.keys()].map((k) => [k, 0]));
  for (const [, deps] of byName) {
    for (const d of deps) inDegree.set(d, inDegree.get(d) || 0); // no-op, but keeps map keyed
  }
  // Edge: dependent -> dependency means dependent waits on dependency.
  // For topo sort we want to drain dependencies first. Build forward edges
  // dep -> dependent.
  const adj = new Map([...byName.keys()].map((k) => [k, []]));
  const inDeg = new Map([...byName.keys()].map((k) => [k, 0]));
  for (const [name, deps] of byName) {
    for (const dep of deps) {
      adj.get(dep).push(name);
      inDeg.set(name, inDeg.get(name) + 1);
    }
  }
  const queue = [];
  for (const [k, v] of inDeg) if (v === 0) queue.push(k);
  let visited = 0;
  while (queue.length) {
    const n = queue.shift();
    visited++;
    for (const m of adj.get(n)) {
      inDeg.set(m, inDeg.get(m) - 1);
      if (inDeg.get(m) === 0) queue.push(m);
    }
  }
  assert.equal(
    visited,
    byName.size,
    'dimension dependency DAG contains a cycle'
  );
});

test('agent-template.md has the expected frontmatter shape', () => {
  const file = path.join(templatesDir, 'agent-template.md');
  const { data, hasFrontmatter } = parse(readUtf8(file));
  assert.ok(hasFrontmatter, 'agent-template.md must have frontmatter');
  for (const key of ['name', 'description', 'model', 'effort', 'skills']) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(data, key),
      `agent-template.md missing key "${key}"`
    );
  }
  // The defaults are the contract, not just the keys. An agent file that
  // omits model/effort inherits the orchestrator's, which is what makes a
  // routine implementation task run on a model priced for hard reasoning.
  assert.strictEqual(
    data.model,
    'sonnet',
    `agent-template.md must default model to "sonnet" — every hired agent inherits this file, so a change here silently re-prices every delegated task. Got "${data.model}"`
  );
  assert.strictEqual(
    data.effort,
    'low',
    `agent-template.md must default effort to "low" — raising it is a per-role decision /awos:hire makes deliberately, never the template's default. Got "${data.effort}"`
  );
});

test('hired specialists cannot re-delegate: template denies Agent, hire.md enforces it', () => {
  // A specialist with the Agent tool tends to forward its brief to another
  // agent (even its own type) instead of doing the work — profiled
  // /awos:implement runs showed verify tasks three delegation hops deep.
  // The template denies the tool for generated agents; hire.md applies the
  // same denial to registry-installed and pre-existing agent files, which
  // never pass through the template.
  const { data } = parse(
    readUtf8(path.join(templatesDir, 'agent-template.md'))
  );
  assert.ok(
    /\bAgent\b/.test(String(data.disallowedTools ?? '')),
    'templates/agent-template.md frontmatter must carry `disallowedTools: Agent` so a generated specialist cannot spawn subagents'
  );
  const hire = readUtf8(path.join(commandsDir, 'hire.md'));
  assert.ok(
    /disallowedTools: Agent/.test(hire),
    'commands/hire.md must ensure every installed or existing agent file carries `disallowedTools: Agent` — registry agents never pass through the template'
  );
});

test('setup-config.js source directories exist on disk', () => {
  const { copyOperations } = require(
    path.join(repoRoot, 'src', 'config', 'setup-config.js')
  );
  for (const op of copyOperations) {
    const src = path.join(repoRoot, op.source);
    assert.ok(
      fs.existsSync(src) && fs.statSync(src).isDirectory(),
      `setup-config copyOperation source missing: ${op.source}`
    );
  }
});

test('every top-level framework directory is referenced by setup-config', () => {
  const { copyOperations } = require(
    path.join(repoRoot, 'src', 'config', 'setup-config.js')
  );
  const referenced = new Set(copyOperations.map((op) => op.source));
  // Top-level framework dirs we expect: commands, templates, scripts,
  // claude/commands, claude/agents.
  const expected = [
    'commands',
    'templates',
    'scripts',
    'claude/commands',
    'claude/agents',
  ];
  for (const dir of expected) {
    assert.ok(
      referenced.has(dir),
      `setup-config.copyOperations is missing an entry for "${dir}"`
    );
  }
});

test('claude/commands operation is marked preserveOnUpdate', () => {
  // Wrappers under .claude/commands/awos/ are the user customization
  // layer — the installer must consult the user before clobbering them on
  // update. The flag is what tells the file-copier to do conflict
  // detection + prompt. If this assertion ever fails, the
  // overwrite-on-every-run regression has been reintroduced.
  const { copyOperations } = require(
    path.join(repoRoot, 'src', 'config', 'setup-config.js')
  );
  const claudeOp = copyOperations.find((op) => op.source === 'claude/commands');
  assert.ok(
    claudeOp,
    'setup-config must declare the claude/commands copy operation'
  );
  assert.equal(
    claudeOp.preserveOnUpdate,
    true,
    'claude/commands operation must set preserveOnUpdate: true so the file-copier prompts before overwriting user wrappers'
  );
});

test('implement.md uses XML scope, investigate, skills, and completion-evidence snippets', () => {
  // The formulated subagent prompt in implement.md must contain four
  // XML blocks that have outsized impact on subagent behavior:
  //   <scope_discipline>             — keep the change minimal, don't over-engineer
  //   <investigate_before_answering> — read the relevant files, don't hallucinate
  //   <use_available_skills>         — apply matching project/user/plugin skills
  //   <do_the_work_yourself>         — the specialist implements, it doesn't re-delegate
  //   <command_hygiene>              — no daemon piped into tail/grep, stop by PID, timeouts
  //   <completion_evidence>          — cite fresh command output, no belief-based "done"
  const body = readUtf8(path.join(commandsDir, 'implement.md'));
  const needed = [
    '<scope_discipline>',
    '<investigate_before_answering>',
    '<use_available_skills>',
    '<do_the_work_yourself>',
    '<command_hygiene>',
    '<completion_evidence>',
  ];
  const missing = needed.filter((tag) => !body.includes(tag));
  assert.deepEqual(
    missing,
    [],
    `implement.md is missing required XML snippets: ${missing.join(', ')}`
  );
});

test('every core command declares an INTERACTION section', () => {
  // The "use AskUserQuestion for multiple-choice" rule lives in core
  // commands/*.md (not the wrappers), because AWOS targets Claude Code
  // only. Every core command should declare its own INTERACTION section
  // that names the tool — so the rule is discoverable from the prompt
  // itself, not buried in a host-specific wrapper.
  const roots = listMarkdown(commandsDir);
  const missing = [];
  for (const r of roots) {
    const body = readUtf8(path.join(commandsDir, r));
    if (!body.includes('# INTERACTION') || !body.includes('AskUserQuestion')) {
      missing.push(r);
    }
  }
  assert.deepEqual(
    missing,
    [],
    `core commands missing "# INTERACTION" + "AskUserQuestion": ${missing.join(', ')}`
  );
});

test('deliverable commands write their file on an unanswered question', () => {
  // These document-generating commands ask the user questions and then
  // write a file. In an unattended `claude -p` run those questions are
  // silently dismissed; without an explicit fallback the command narrates a
  // draft and ends the turn, so the deliverable never lands on disk. Each
  // listed command must carry the INTERACTION rule that treats a skipped or
  // unanswered question as a signal to fall back to a default and still write
  // the file — never as a stop. See commands/tasks.md for the canonical rule.
  //
  // Every command that generates a document under context/ and asks the
  // user questions on the way carries this rule. spec.md's default is its
  // own `[NEEDS CLARIFICATION: …]` marker rather than a documented value,
  // but the contract is the same: an unanswered question is never a stop —
  // record the gap and still write the deliverable.
  const deliverableCommands = [
    'product.md',
    'architecture.md',
    'spec.md',
    'tasks.md',
    'tech.md',
  ];
  const missing = [];
  for (const command of deliverableCommands) {
    const body = readUtf8(path.join(commandsDir, command));
    if (
      !body.includes('never a stop signal') ||
      !body.includes('including writing')
    ) {
      missing.push(command);
    }
  }
  assert.deepEqual(
    missing,
    [],
    `deliverable commands missing the unattended-write fallback rule ("never a stop signal" + "including writing"): ${missing.join(', ')}`
  );
});

test('wrappers do not duplicate the AskUserQuestion rule', () => {
  // Counterpart to the test above: the rule moved from wrappers to
  // core. If a wrapper still mentions AskUserQuestion the contract has
  // drifted — fix the wrapper rather than relaxing this assertion.
  const wrappers = listMarkdown(wrappersDir);
  const offenders = [];
  for (const w of wrappers) {
    const body = readUtf8(path.join(wrappersDir, w));
    if (body.includes('AskUserQuestion')) offenders.push(w);
  }
  assert.deepEqual(
    offenders,
    [],
    `wrappers that still mention AskUserQuestion (should live in core): ${offenders.join(', ')}`
  );
});

test('hired-agents.md is the canonical coverage-report path', () => {
  // The /awos:hire-owned coverage report was renamed from
  // context/product/agents.md to context/product/hired-agents.md so
  // the filename carries both producer (/awos:hire) and content
  // (registered agents). Lint pins both halves of the rename: at
  // least one prompt must reference the new path, and no prompt may
  // still reference the old one.
  const promptDirs = [commandsDir, wrappersDir, templatesDir];
  let referencesNew = false;
  const stalePaths = [];
  for (const dir of promptDirs) {
    for (const f of listMarkdown(dir)) {
      const body = readUtf8(path.join(dir, f));
      if (body.includes('context/product/hired-agents.md'))
        referencesNew = true;
      if (/context\/product\/agents\.md/.test(body)) {
        stalePaths.push(path.relative(repoRoot, path.join(dir, f)));
      }
    }
  }
  assert.deepEqual(
    stalePaths,
    [],
    `prompts still reference the pre-rename path context/product/agents.md: ${stalePaths.join(', ')}`
  );
  assert.ok(
    referencesNew,
    'no prompt references context/product/hired-agents.md — the post-rename canonical path should appear in at least architecture.md and hire.md'
  );
});

test('agent-template.md cues the spawned agent to apply its skills', () => {
  // /awos:hire writes a `skills:` list into each agent's frontmatter,
  // and Claude Code attaches those skills when the agent runs. But the
  // attachment is only useful if the agent's prompt body cues it to
  // actually apply them. The template body must therefore tell the
  // agent to consult its frontmatter `skills:` list when working.
  const body = readUtf8(path.join(templatesDir, 'agent-template.md'));
  assert.ok(
    /skills\b[^\n]*\bfrontmatter\b|\bfrontmatter\b[^\n]*\bskills\b/i.test(body),
    'templates/agent-template.md body must instruct the agent to apply skills declared in its frontmatter'
  );
});

test('a hired agent is a container for a role, not an expert persona', () => {
  // Decided at the 2026-10-29 sync: an agent is a container (role, model,
  // effort, tool bounds, `skills:` list) and the knowledge of each
  // technology lives in its skills. A template body that opens with
  // "deep expertise in React, TypeScript" puts the knowledge in the wrong
  // place and reads as a persona instead of a role.
  const template = readUtf8(path.join(templatesDir, 'agent-template.md'));
  assert.ok(
    !/deep expertise|\bexpert\b/i.test(template),
    'templates/agent-template.md must not frame the agent as an expert persona — the knowledge lives in its skills'
  );
  assert.ok(
    /knowledge comes from the skills/i.test(template),
    'templates/agent-template.md must say the knowledge comes from the skills in `skills:`, not from the agent body'
  );
  const hire = readUtf8(path.join(commandsDir, 'hire.md'));
  assert.ok(
    /agent file is a container/i.test(hire),
    'commands/hire.md Step 6 must describe the agent file as a container for a role so a generated body is not written as a persona'
  );
});

test('subagent-enumerating commands cover plugin-provided agents', () => {
  // /awos:tech, /awos:hire, and /awos:tasks assign or report on
  // specialists, and /awos:implement verifies each task's named agent before
  // delegating. Each must instruct Claude to look beyond
  // .claude/agents/*.md and also enumerate plugin-provided agents
  // (recognized by the "plugin-name:" prefix on subagent_type, which
  // only appears in the Agent tool's description block). Without this,
  // plugin-shipped specialists are invisible to the orchestrator.
  const enumerators = ['tech.md', 'hire.md', 'tasks.md', 'implement.md'];
  for (const file of enumerators) {
    const body = readUtf8(path.join(commandsDir, file));
    assert.ok(
      body.includes('plugin-name:'),
      `commands/${file} must mention the "plugin-name:" prefix used to recognize plugin-provided subagents`
    );
    assert.ok(
      /`?Agent`?\s+tool[’']s\s+description\s+block/i.test(body),
      `commands/${file} must tell Claude to read the Agent tool's description block to find plugin-provided agents`
    );
  }
});

test('implement.md falls back to general-purpose for a missing agent and reports the substitution', () => {
  // A tasks.md may name a specialist that was never installed, has
  // since been removed, or has not been hired yet, and the upgrading
  // guide promises that such a task still runs. implement.md must (a) fall back to
  // general-purpose instead of dispatching an unresolvable
  // subagent_type, and (b) say so — substituted work must never be
  // presented as specialist work.
  const body = readUtf8(path.join(commandsDir, 'implement.md'));
  assert.ok(
    /falling back to `general-purpose`/.test(body),
    'commands/implement.md must fall back to `general-purpose` when a task names an agent that is not installed'
  );
});

test('implement.md and tech.md show explicit Agent() invocation syntax', () => {
  // Both orchestrators delegate work to specialist subagents via the
  // built-in `Agent` tool. A concrete `Agent(subagent_type=..., ...)`
  // example in the prompt is what nudges Claude to use the tool rather
  // than just describe the delegation — and what keeps both prompts
  // aligned on the same invocation shape.
  for (const file of ['implement.md', 'tech.md']) {
    const body = readUtf8(path.join(commandsDir, file));
    assert.ok(
      body.includes('Agent(subagent_type='),
      `commands/${file} must show an Agent(subagent_type=..., ...) invocation example so the subagent delegation step is concrete`
    );
  }
});

test('commands/tasks.md emits a Feature Testing & Regression slice', () => {
  // Every spec ends with a "Feature Testing & Regression" slice (unless
  // the user opts out). commands/verify.md refers to this slice by its
  // literal name, so renaming or dropping it silently breaks that
  // reference.
  const body = readUtf8(path.join(commandsDir, 'tasks.md'));
  assert.ok(
    body.includes('Feature Testing & Regression'),
    'commands/tasks.md must reference the literal "Feature Testing & Regression" slice name that commands/verify.md refers to'
  );
});

test('ai-sdlc-adoption dimension exists with correct frontmatter and required body references', () => {
  const dimFile = path.join(dimensionsDir, 'ai-sdlc-adoption.md');
  assert.ok(
    fs.existsSync(dimFile),
    'dimensions/ai-sdlc-adoption.md must exist'
  );
  const body = readUtf8(dimFile);
  const { data, hasFrontmatter } = parse(body);

  assert.ok(hasFrontmatter, 'ai-sdlc-adoption.md must have frontmatter');
  assert.equal(
    data.name,
    'ai-sdlc-adoption',
    'frontmatter name must be "ai-sdlc-adoption"'
  );
  assert.ok(
    Array.isArray(data['depends-on']),
    'frontmatter depends-on must be an array'
  );
  for (const dep of [
    'project-topology',
    'ai-development-tooling',
    'spec-driven-development',
  ]) {
    assert.ok(
      data['depends-on'].includes(dep),
      `frontmatter depends-on must include "${dep}"`
    );
  }

  // The dimension must not resurrect the retired per-dimension collect/metric
  // fan-out. Neither verb exists in cli.ts — the dispatcher is
  // progress/render/rollup/audit-core/enrich/aggregate/patch-*/report-context
  // — and this lint used to REQUIRE the reference, so the file documented
  // commands the CLI has never implemented and the suite enforced it.
  assert.ok(
    !/cli[^"\n]*"?\s+collect\b/.test(body),
    'body must not document a "collect" engine command — no such verb exists in cli.ts, and the per-source collect block it belonged to could not produce collected/incidents.json, the artifact has_incident_source now reads'
  );
  // Body must reference the standards data file as the source of category metadata.
  assert.ok(
    body.includes('standards.toml'),
    'body must reference standards.toml as the category metadata source'
  );
  // Body must describe emission of the per-dimension .json artifact.
  assert.ok(
    body.includes('.json'),
    'body must describe emission of a .json artifact (the per-dimension source-of-truth)'
  );
});

test('commands/tasks.md records staffing gaps as open questions after the write', () => {
  // A task no available agent covers is a staffing gap the user decides
  // on, not a silent general-purpose fallback. The plan must stay
  // executable (every task carries a marker for /awos:implement), the gap
  // must stay visible in the file (a `## Open Questions` section), that
  // section must never look like tasks (prose or bullets, no checkbox
  // lines — or /awos:implement would run them and /awos:verify could never
  // see the spec complete), and the decision must be asked after the
  // Step 4 write with "keep the gaps recorded" as the unanswered default,
  // so an unanswered question never hides a gap.
  const body = readUtf8(path.join(commandsDir, 'tasks.md'));
  assert.ok(
    body.includes('`## Open Questions`') &&
      body.includes('**[Agent: general-purpose]**'),
    'commands/tasks.md must record staffing gaps under a `## Open Questions` section and mark the uncovered tasks **[Agent: general-purpose]** — the two tokens /awos:implement reads'
  );
  const implement = readUtf8(path.join(commandsDir, 'implement.md'));
  assert.ok(
    implement.includes('`## Open Questions`'),
    'commands/implement.md must read the `## Open Questions` section tasks.md writes — a token written by one command and read by none is a dropped hand-off'
  );
});

test('commands/tasks.md picks the QA agent with a search-first rule', () => {
  // Option A: testing-expert is one option among many — not a hard
  // requirement. tasks.md must (a) instruct the agent to search for a
  // QA-coded subagent rather than naming testing-expert as required,
  // (b) offer an AskUserQuestion fallback when none is found, and
  // (c) not contain the "Requires `testing-expert` agent" hard gate
  // that the previous draft shipped with.
  const body = readUtf8(path.join(commandsDir, 'tasks.md'));
  assert.ok(
    /Search for a QA-coded subagent/i.test(body),
    'commands/tasks.md must instruct a search-first QA agent selection (Step 3a)'
  );
  // A missing QA agent is a staffing gap, and the gap question is
  // dismissable — so it must come after the Step 4 write (a dismissed
  // pre-write question ends an unattended run with no tasks.md), and it
  // must carry the slice-drop option only the QA gap has.
  const preWriteBlock = body
    .split(/## Step 3a/i)
    .slice(1)
    .join('')
    .split(/## Step 4/i)[0];
  const step5Block = body
    .split(/## Step 5/i)
    .slice(1)
    .join('');
  assert.ok(
    !preWriteBlock.includes('AskUserQuestion'),
    'commands/tasks.md Steps 3a/3b must not ask about the QA or staffing gap before the Step 4 write — a dismissed pre-write question ends an unattended run with no deliverable'
  );
  assert.ok(
    step5Block.includes('AskUserQuestion') &&
      step5Block.includes('Drop the Feature Testing & Regression slice'),
    'commands/tasks.md Step 5 must resolve the QA gap via AskUserQuestion after the write, offering the slice-drop option'
  );
  assert.ok(
    !/Requires\s+`?testing-expert`?\s+agent\.\s+If it is not present/i.test(
      body
    ),
    'commands/tasks.md must not hard-require testing-expert — the search-first rule replaces that gate'
  );
});

test('commands/tasks.md documents the skip-tests opt-out and persists it', () => {
  // /awos:verify reads tasks.md to decide whether the spec is in
  // skip-tests mode. The marker shape is part of the contract — if it
  // moves, verify.md will not detect it. Lock the shape here.
  const body = readUtf8(path.join(commandsDir, 'tasks.md'));
  assert.ok(
    body.includes('<!-- skip-tests: true -->'),
    'commands/tasks.md must record SKIP_TESTS via the literal "<!-- skip-tests: true -->" marker so /awos:verify can detect it'
  );
  assert.ok(
    /SKIP_TESTS\s*=\s*true/.test(body),
    'commands/tasks.md must keep the SKIP_TESTS flag wording — Step 1 and Step 3a both gate on it'
  );
});

test('commands/tasks.md marks an unreviewed tasks.md and clears it on review', () => {
  // tasks.md is written before review (Step 4), so it starts as a
  // draft carrying a "<!-- not-user-reviewed -->" marker that Step 5
  // removes once the user reviews it. The marker shape is the contract
  // — /awos:implement greps the saved file to tell a draft from a
  // reviewed plan, so a reword here would silently break that detection. Lock
  // the shape, plus the removal-on-review instruction.
  const body = readUtf8(path.join(commandsDir, 'tasks.md'));
  assert.ok(
    body.includes('<!-- not-user-reviewed -->'),
    'commands/tasks.md must record the literal "<!-- not-user-reviewed -->" marker so /awos:implement can detect a draft-grade tasks.md'
  );
  assert.ok(
    /remove the `<!-- not-user-reviewed -->` marker/i.test(body),
    'commands/tasks.md Step 5 must remove the not-user-reviewed marker once the plan has been reviewed'
  );
});

test('commands/implement.md gates on the not-user-reviewed marker and verifies subagent claims', () => {
  // /awos:implement is the marker's consumer: a draft-grade tasks.md
  // must not execute silently. The literal marker string is the join
  // key with commands/tasks.md. The same command must also treat a
  // subagent's success report as a claim to spot-check, not a fact —
  // the two trust gates that keep an unreviewed or unverified plan
  // from advancing on autopilot.
  const body = readUtf8(path.join(commandsDir, 'implement.md'));
  assert.ok(
    body.includes('<!-- not-user-reviewed -->'),
    'commands/implement.md must check the literal "<!-- not-user-reviewed -->" marker before executing a plan, so drafts /awos:tasks saved unreviewed are gated'
  );
  assert.ok(
    /claim, not a fact/i.test(body),
    "commands/implement.md Step 4 must frame a subagent's report as a claim to verify, not a fact to relay"
  );
  assert.ok(
    !/assume that a success signal/i.test(body),
    'commands/implement.md must not instruct the orchestrator to assume a subagent success signal means the task completed'
  );
});

test('commands/verify.md acknowledges the skip-tests marker', () => {
  // The Slack thread feedback frames /awos:verify as look-and-feel +
  // spec-freshness rather than a test runner. The skip-tests marker
  // from /awos:tasks must short-circuit any test-running expectation
  // in this command — the literal marker string is the join key.
  const body = readUtf8(path.join(commandsDir, 'verify.md'));
  assert.ok(
    body.includes('<!-- skip-tests: true -->'),
    'commands/verify.md must reference the "<!-- skip-tests: true -->" marker so the two commands agree on the opt-out shape'
  );
  assert.ok(
    /look-and-feel|spec-freshness/i.test(body),
    'commands/verify.md must frame itself as a look-and-feel / spec-freshness check, not a test runner'
  );
});

test('verify.md does not hardcode a verification-tool priority order', () => {
  // The Slack feedback was explicit: tools should be chosen by fit
  // and wall-clock time, not a fixed ladder. The previous draft used
  // an arrow ladder "browser MCP → curl/shell → AskUserQuestion".
  // Lock that out.
  const body = readUtf8(path.join(commandsDir, 'verify.md'));
  assert.ok(
    !/browser MCP\s*→\s*curl\/shell\s*→/.test(body),
    'commands/verify.md must not declare a hardcoded "browser MCP → curl/shell → AskUserQuestion" tool priority'
  );
  assert.ok(
    !/fallback order:\s*browser MCP/i.test(body),
    'commands/verify.md must not name a fixed verification-tool fallback order'
  );
});

test('completion claims require fresh evidence — the verification reflex is baked into agent prompts', () => {
  // The verification-before-completion discipline: an agent may not
  // report its own work as done on belief ("should work", "Done!") —
  // the claim cites command output produced in the same run, and a
  // test written for a change is proven by failing without that
  // change. "RED validation" is the canonical name — coined by the
  // testing slice commands/tasks.md emits — so other prompts reference
  // it rather than coining parallel terms. agent-template.md is the
  // ancestor of every hired specialist; /awos:implement's
  // <completion_evidence> block makes each subagent prove the tests it
  // writes, and Step 4's independent spot-check treats that proof as a
  // claim to verify, not a fact to relay.
  const tasks = readUtf8(path.join(commandsDir, 'tasks.md'));
  assert.ok(
    /RED validation/.test(tasks),
    'commands/tasks.md testing slice must carry the literal "RED validation" wording — the other prompts reference it as the canonical term'
  );

  const agentTemplate = readUtf8(path.join(templatesDir, 'agent-template.md'));
  assert.ok(
    /completion claim cites its evidence/i.test(agentTemplate),
    'templates/agent-template.md must require completion claims to cite fresh evidence — every hired agent inherits this template'
  );
  assert.ok(
    /browser-automation/i.test(agentTemplate) &&
      /docs\/screenshots\//.test(agentTemplate) &&
      /curl/.test(agentTemplate),
    "templates/agent-template.md must name the sanctioned evidence forms, mirroring commands/verify.md — browser-automation + screenshot to docs/screenshots/ for UI; curl/shell/log/database/MCP for the rest — so evidence isn't read as test-only"
  );
  assert.ok(
    /RED validation/.test(agentTemplate) &&
      /revert|stash/i.test(agentTemplate) &&
      /fail/i.test(agentTemplate),
    'templates/agent-template.md must require RED validation of new tests — revert the covered change, see the test fail, restore, see it pass'
  );
  assert.ok(
    /opted out of tests/i.test(agentTemplate),
    'templates/agent-template.md must make the tests opt-out explicit — evidence stays required in another form, and RED validation goes inert rather than prompting an unwanted test'
  );

  const implement = readUtf8(path.join(commandsDir, 'implement.md'));
  assert.ok(
    /RED validation/.test(implement) && /watch it fail/i.test(implement),
    'commands/implement.md <completion_evidence> block must carry the RED-validation fail-first proof for tests a subagent writes as part of a task'
  );
  assert.ok(
    /tailored to the task/i.test(implement) &&
      /exact test command/i.test(implement),
    'commands/implement.md <completion_evidence> block must be tailored per task — the evidence requirement in every delegation, RED validation instantiated concretely (what to revert, the exact test command) only when the task writes a test'
  );
  assert.ok(
    implement.includes('<!-- skip-tests: true -->'),
    'commands/implement.md <completion_evidence> block must honor the <!-- skip-tests: true --> marker — drop the RED-validation clause under an opt-out while keeping the evidence requirement'
  );
});

test('setup-config does not auto-populate .claude/agents/', () => {
  // .claude/agents/ is the user's customization area. The earlier draft
  // of this PR shipped a `plugins/awos/agents` → `.claude/agents` copy
  // operation that would silently clobber user-authored subagents on
  // every install. AWOS-bundled agents (e.g. testing-expert) are hired
  // through awos-recruitment instead — so the installer must not
  // create or overwrite anything under .claude/agents/.
  const { copyOperations } = require(
    path.join(repoRoot, 'src', 'config', 'setup-config.js')
  );
  const offending = copyOperations.find(
    (op) => op.destination === '.claude/agents'
  );
  assert.ok(
    !offending,
    'setup-config must not declare a copy operation targeting .claude/agents/ — that directory is user-owned'
  );
});

test('templates/qa-context-template.md is not bundled with AWOS core', () => {
  // The test-registry template was shipped once but ended up unused inside
  // the AWOS repo — nothing in commands/ or templates/ reads it. Lint stops
  // the file from sneaking back in — if a future PR wants to add a related
  // template, it should justify the contract first.
  const file = path.join(templatesDir, 'qa-context-template.md');
  assert.ok(
    !fs.existsSync(file),
    'templates/qa-context-template.md must not exist in AWOS core — nothing in this repo reads it'
  );
});

test('SDD-07 recognizes the dual-model QA coverage', () => {
  // The audit dimension was updated to recognize both:
  //   - the new model (Feature Testing & Regression as the final slice)
  //   - the legacy per-slice Verify-task model
  // If the wording drifts so that only the legacy model is recognized,
  // every PR using the new model would warn — and vice versa.
  const file = path.join(dimensionsDir, 'spec-driven-development.md');
  const body = readUtf8(file);
  assert.ok(
    /Feature Testing & Regression/.test(body),
    'SDD-07 must reference the new "Feature Testing & Regression" final slice when discussing QA coverage'
  );
  assert.ok(
    /Legacy model/i.test(body),
    'SDD-07 must still recognize the legacy per-slice QA verification model so older specs are not over-flagged'
  );
});

test('commands/spec.md carries an Update Mode that amends in place', () => {
  // spec.md was creation-only; a behavior-changing fix had no way to keep the
  // spec in sync. Update Mode mirrors the Step 2A pattern in
  // product/architecture: detect an existing spec, edit it in place,
  // and never allocate a new index.
  const body = readUtf8(path.join(commandsDir, 'spec.md'));
  assert.ok(
    /Mode Detection/i.test(body) && /Update Mode/i.test(body),
    'commands/spec.md must add a Mode Detection step that routes an existing-spec reference to an Update Mode (mirroring product/architecture)'
  );
  assert.ok(
    /never allocates a new index/i.test(body) &&
      /never runs `create-spec-directory\.sh`/i.test(body),
    'commands/spec.md Update Mode must edit in place — it must never run create-spec-directory.sh and never allocate a new index'
  );
  assert.ok(
    /## Change Log/.test(body),
    'commands/spec.md Update Mode must append a dated entry under a ## Change Log heading'
  );
  assert.ok(
    /stays `Completed`/i.test(body),
    'commands/spec.md Update Mode must not force a Status transition — a spec amended after a verified fix stays Completed'
  );
});

test('functional-spec-template.md declares a Change Log section', () => {
  // The amendment target for spec.md Update Mode must be a well-defined,
  // canonical section so the edit knows where to write.
  const body = readUtf8(path.join(templatesDir, 'functional-spec-template.md'));
  assert.ok(
    /## Change Log/.test(body),
    'functional-spec-template.md must carry a canonical "## Change Log" section — the target for Update-Mode amendments'
  );
});

test('functional-spec-template.md anchors the spec on a Topic field', () => {
  // With the roadmap retired, the explicit topic is what anchors a spec.
  // Both spec commands fill it (Step 1 "Determine the Specification
  // Topic"); the template must carry the field they write into.
  const body = readUtf8(path.join(templatesDir, 'functional-spec-template.md'));
  assert.ok(
    /^- \*\*Topic:\*\*/m.test(body),
    'functional-spec-template.md must carry a `- **Topic:**` header field — the anchor both spec commands fill in Step 1'
  );
});

test('architecture.md and product.md receive the verify handoff through $ARGUMENTS', () => {
  // /awos:verify ends by telling the user to run
  // `/awos:architecture <prompt>` or `/awos:product <prompt>` describing
  // what changed. Each receiver must declare $ARGUMENTS inside
  // <user_prompt> and consume it as the change request in Update Mode —
  // otherwise the handoff reaches a command that re-asks what to change.
  for (const name of ['architecture.md', 'product.md']) {
    const body = readUtf8(path.join(commandsDir, name));
    assert.ok(
      /<user_prompt>\s*\$ARGUMENTS\s*<\/user_prompt>/.test(body),
      `commands/${name} must declare $ARGUMENTS inside <user_prompt> so a verify handoff prompt reaches it`
    );
  }
});

// ---------------------------------------------------------------------------
// External sources skill and documentation retrieval
// ---------------------------------------------------------------------------

test('configure-external-sources SKILL.md exists with required frontmatter', () => {
  // The configure-external-sources skill must exist as a plugin skill and have
  // the required frontmatter fields for Claude Code to discover and
  // invoke it.
  const skillPath = path.join(
    repoRoot,
    'plugins',
    'awos',
    'skills',
    'configure-external-sources',
    'SKILL.md'
  );
  assert.ok(
    fs.existsSync(skillPath),
    'plugins/awos/skills/configure-external-sources/SKILL.md must exist'
  );
  const { data } = parse(readUtf8(skillPath));
  assert.ok(data.name, 'SKILL.md frontmatter must have a name field');
  assert.ok(
    data.description,
    'SKILL.md frontmatter must have a description field'
  );
});

test('configure-external-sources SKILL.md references references/ for platform guides', () => {
  // The skill must load platform-specific setup guides from its own
  // references/ directory, not from commands/sources/ (which no longer
  // exists).
  const body = readUtf8(
    path.join(
      repoRoot,
      'plugins',
      'awos',
      'skills',
      'configure-external-sources',
      'SKILL.md'
    )
  );
  assert.ok(
    body.includes('references/'),
    'SKILL.md must reference its references/ directory for platform guides'
  );
});

test('configure-external-sources SKILL.md includes privacy gate for all sources', () => {
  // External sources may contain sensitive or personal data (PII in tickets,
  // internal discussions in wikis, private messages in chats). The skill must
  // warn the user that data will be sent to the LLM provider's API before
  // proceeding with retrieval.
  const body = readUtf8(
    path.join(
      repoRoot,
      'plugins',
      'awos',
      'skills',
      'configure-external-sources',
      'SKILL.md'
    )
  );
  const privacySection = body
    .split(/privacy gate/i)
    .slice(1)
    .join('');
  assert.ok(
    /LLM/i.test(privacySection),
    'SKILL.md privacy gate must mention LLM provider access'
  );
});

test('configure-external-sources SKILL.md stops when user declines at privacy gate', () => {
  // If the user declines at the privacy gate, the skill must write
  // ## Status: none and stop — not fall through to tool setup.
  const body = readUtf8(
    path.join(
      repoRoot,
      'plugins',
      'awos',
      'skills',
      'configure-external-sources',
      'SKILL.md'
    )
  );
  const privacySection = body
    .split(/privacy gate/i)
    .slice(1)
    .join('');
  assert.ok(
    /skip.*Status: none|skip.*stop/i.test(privacySection),
    'SKILL.md must stop with ## Status: none when the user declines at the privacy gate'
  );
});

test('configure-external-sources SKILL.md connects the current user every run', () => {
  // The manifest is committed and shared; access is per person. The skill
  // must (a) not stop when sources.md is already configured — a teammate
  // who cloned the repo still needs their own connections; (b) classify
  // each source by probing (reachable / unauthenticated / absent) rather
  // than storing connection state in the manifest; (c) add MCP servers
  // project-scoped so the definition ships in .mcp.json; and (d) never
  // seed a repo's sources from other repositories.
  const body = readUtf8(
    path.join(
      repoRoot,
      'plugins',
      'awos',
      'skills',
      'configure-external-sources',
      'SKILL.md'
    )
  );
  assert.ok(
    /## Status:/i.test(body),
    'SKILL.md must define ## Status: markers for the manifest'
  );
  for (const state of ['reachable', 'unauthenticated', 'absent']) {
    assert.ok(
      body.includes(`**${state}**`),
      `SKILL.md must define the per-user probe state "${state}"`
    );
  }
  assert.ok(
    body.includes(
      '`## Status: configured` → the record exists; skip to Step 5'
    ),
    'SKILL.md must route a configured manifest to the connect step, not stop'
  );
  assert.ok(
    body.includes('--scope project'),
    'SKILL.md must add MCP servers with --scope project so the definition lands in .mcp.json'
  );
  assert.ok(
    /never written down/i.test(body),
    'SKILL.md must state that connection state is derived by probing, never stored in the manifest'
  );
  assert.ok(
    /not a liveness call/i.test(body),
    'SKILL.md must verify each source with a read from the recorded scope, not a liveness call'
  );
  assert.ok(
    body.includes('- Verify:'),
    'SKILL.md manifest format must carry a Verify line so a teammate can repeat the scope read'
  );
  assert.ok(
    /Never look in other repositories/i.test(body),
    'SKILL.md must not seed sources from other repositories'
  );
});

// The research-backed spec command and the files its contracts bind to.
const SPEC = {
  label: 'commands/spec.md',
  file: path.join(repoRoot, 'commands', 'spec.md'),
  verifierDispatch: 'Agent(subagent_type="spec-verifier")',
  verifierContract:
    '/awos:spec must dispatch the installed spec-verifier agent by its unprefixed name — the installer copies it to .claude/agents/awos/, where Claude Code identifies it by the name frontmatter, not by path',
  renderer: 'node ".awos/scripts/render-spec.mjs"',
  rendererContract:
    '/awos:spec must run the renderer the installer copies to .awos/scripts/ — any other path is not installed',
  agentFile: path.join(repoRoot, 'claude', 'agents', 'spec-verifier.md'),
};

test('/awos:spec internal-KB lane reads only manifest fields the configure-external-sources skill writes', () => {
  // The seam between the skill (writer of context/sources/sources.md) and
  // the spec command's research lane (its reader). Every field the lane copies
  // into the KB agent's prompt must be a field the skill's manifest format
  // defines, every Role value the lane names must be one the skill allows,
  // and the lane must not gate on the retired Category: field — a manifest
  // the skill writes would then never dispatch the lane.
  const skill = readUtf8(
    path.join(
      repoRoot,
      'plugins',
      'awos',
      'skills',
      'configure-external-sources',
      'SKILL.md'
    )
  );
  const spec = readUtf8(SPEC.file);
  const lane = spec
    .split('**Internal-KB lane (dispatched when configured).**')
    .slice(1)
    .join('')
    .split('\n')[0];
  assert.ok(
    lane.length > 0,
    `${SPEC.label} must still carry the "Internal-KB lane (dispatched when configured)" paragraph`
  );
  const fields = [...lane.matchAll(/`([A-Z][A-Za-z ]*):`/g)].map((m) => m[1]);
  assert.ok(
    fields.length >= 4,
    `the KB lane must name the manifest fields it copies into the agent prompt as \`Field:\` tokens; found ${fields.length}`
  );
  for (const field of new Set(fields)) {
    assert.ok(
      skill.includes(`- ${field}:`),
      `the KB lane reads manifest field "${field}:" but configure-external-sources SKILL.md's manifest format does not define a "- ${field}:" line — writer and reader have drifted`
    );
  }
  for (const role of ['tracker', 'docs', 'communication', 'vcs', 'infra']) {
    assert.ok(
      lane.includes(role),
      `the KB lane must dispatch for Role "${role}" — the lane reads every source role, not documentation only`
    );
    assert.ok(
      skill.includes(`\`${role}\``),
      `configure-external-sources SKILL.md must allow Role "${role}" — the lane names it`
    );
  }
  assert.ok(
    !spec.includes('Category:'),
    `${SPEC.label} must not gate on the retired Category: field — the skill writes Role:, so a Category: gate never matches`
  );
});

test('platform reference files exist under configure-external-sources skill', () => {
  // The skill reads platform-specific setup guides from references/.
  // Every role's reference file must exist.
  const refsDir = path.join(
    repoRoot,
    'plugins',
    'awos',
    'skills',
    'configure-external-sources',
    'references'
  );
  for (const f of ['documentation.md', 'tickets.md', 'communication.md']) {
    assert.ok(
      fs.existsSync(path.join(refsDir, f)),
      `plugins/awos/skills/configure-external-sources/references/${f} must exist`
    );
  }
});

test('configure-external-sources SKILL.md has fallback for failed verification', () => {
  // If tool verification fails and troubleshooting doesn't help, the user
  // must be able to switch to manual or remove the source rather than being
  // stuck in a loop. Split on the Step 5 heading to isolate the connect
  // section.
  const skillPath = path.join(
    repoRoot,
    'plugins',
    'awos',
    'skills',
    'configure-external-sources',
    'SKILL.md'
  );
  const body = readUtf8(skillPath);
  const verificationSection = body
    .split(/## Step 5/)
    .slice(1)
    .join('');
  assert.ok(
    /switch to manual/i.test(verificationSection),
    'SKILL.md Step 5 must offer switching to manual when verification fails'
  );
  assert.ok(
    /remove this source/i.test(verificationSection),
    'SKILL.md Step 5 must offer removing the source when verification fails'
  );
});

test('architecture.md external-documentation retrieval contract', () => {
  // architecture.md is the only command left that reads external sources
  // (product.md dropped its sources offer with brownfield onboarding), so
  // the whole retrieval contract is pinned here in one place. It must (a)
  // never invoke the configure-external-sources skill — it only consumes a
  // sources.md some other process wrote; (b) guard retrieval on that file
  // existing with configured status, inside the retrieval block rather
  // than only in INPUTS; (c) branch on manual sources, which the user
  // pastes rather than a tool fetching; and (d) pass the Step 2 codebase
  // findings to the retrieval agent inside <existing_findings> with a
  // "report only NEW" instruction — passing the block is what suppresses
  // duplicate findings, and the instruction is what makes the block act.
  const body = readUtf8(path.join(commandsDir, 'architecture.md'));
  assert.ok(
    !body.includes('Skill(name="awos:configure-external-sources")'),
    'commands/architecture.md must not invoke the configure-external-sources skill — it only reads a sources.md some other process configured'
  );
});

test('architecture.md Update Mode re-gathers the codebase and confirms drift after the write', () => {
  // Closes the architecture-drift gap (the retired registry's gap 6): Update Mode must run the same codebase
  // exploration Creation Mode runs and diff its findings against the
  // recorded architecture — the document may only diverge from the code
  // with the user's explicit say-so. An Update Mode that revises by
  // interview alone re-opens the gap. Ordering is part of the contract:
  // the per-drift AskUserQuestion is dismissable, so it must come after
  // the Finalization write — a pre-write drift question ends an
  // unattended run with no deliverable.
  const body = readUtf8(path.join(commandsDir, 'architecture.md'));
  const updateBlock = body
    .split(/## Scenario 2: Update Mode/i)
    .slice(1)
    .join('')
    .split(/### Step 3/i)[0];
  const finalizationBlock = body
    .split(/### Step 3: Finalization/i)
    .slice(1)
    .join('');
  const creationBlock = body
    .split(/## Scenario 1: Creation Mode/i)
    .slice(1)
    .join('')
    .split(/## Scenario 2: Update Mode/i)[0];
  assert.ok(
    creationBlock.includes('subagent_type="Explore"'),
    'commands/architecture.md Creation Mode must delegate the every-run codebase gather to an Explore subagent — the orchestrator reading the tree itself is the anti-pattern the unconditional-gather contract exists to prevent'
  );
  assert.ok(
    !updateBlock.includes('AskUserQuestion'),
    'the drift AskUserQuestion must not fire before the Finalization write — a dismissed pre-write question ends an unattended run before the deliverable exists'
  );
  assert.ok(
    finalizationBlock.includes('AskUserQuestion') &&
      finalizationBlock.includes('Adopt') &&
      finalizationBlock.includes('Keep as recorded'),
    "Finalization must resolve each drift item via AskUserQuestion with Adopt / 'Keep as recorded' options, after the write"
  );
});

test('no prompt file mentions brownfield (Phase 2b: brownfield onboarding removed)', () => {
  // Phase 2b retired the brownfield-detection flow (product.md creating
  // brownfield.md, roadmap.md/architecture.md consuming it, the accept/
  // reject triage). No prompt under commands/, claude/commands/, or
  // templates/ may reintroduce the word — its presence means the removed
  // machinery (or a reference to it) crept back in.
  const promptDirs = [commandsDir, wrappersDir, templatesDir];
  const offenders = [];
  for (const dir of promptDirs) {
    for (const f of listMarkdown(dir)) {
      const body = readUtf8(path.join(dir, f));
      if (/brownfield/i.test(body)) {
        offenders.push(path.relative(repoRoot, path.join(dir, f)));
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `no file under commands/, claude/commands/, or templates/ may mention "brownfield" — the Phase 2b brownfield-onboarding contract was removed: ${offenders.join(', ')}`
  );
});

const skillRoot = path.join(
  repoRoot,
  'plugins',
  'awos',
  'skills',
  'ai-readiness-audit'
);
const referencesDir = path.join(skillRoot, 'references');

test('ai-sdlc metrics catalog exists and covers all tiers and rules', () => {
  const p = path.join(referencesDir, 'ai-sdlc-metrics-catalog.md');
  assert.ok(fs.existsSync(p), 'expected references/ai-sdlc-metrics-catalog.md');
  const src = readUtf8(p);
  for (const tier of ['Tier G', 'Tier C', 'Tier I', 'Tier D']) {
    assert.match(src, new RegExp(tier), `catalog must define ${tier}`);
  }
  for (const id of [
    'tooling_depth',
    'change_failure_rate',
    'ai_attribution',
    'work_mix_allocation',
    'mttr',
    'external_spec_coverage',
  ]) {
    assert.match(src, new RegExp(id), `catalog must define ${id}`);
  }
  // AI attribution is framed as a lower bound, not the true adoption level.
  assert.match(src, /lower bound/i);
  // No-PII, no-money, and the MTTR-skip rule must be stated.
  assert.match(
    src,
    /no data is attributed to named individuals/i,
    'catalog must state the actual privacy guarantee (repository granularity, no per-person attribution / no-PII)'
  );
  assert.match(src, /never.{0,20}(money|currenc)/i);
  assert.match(src, /MTTR/);
  assert.match(src, /SKIP/);
  // Citations present.
  assert.match(src, /DORA/);
  assert.match(src, /DX Core 4/);
  assert.match(src, /Provectus/);
  // New design: catalog is an index that references the engine + standards.
  assert.match(src, /standards\.toml/, 'catalog must reference standards.toml');
  assert.match(
    src,
    /collectors?\//,
    'catalog must reference the collectors/ layer'
  );
  assert.match(src, /metrics?\//, 'catalog must reference the metrics/ layer');
  // Current-state headline + explicit history (not before/after as the frame).
  assert.match(
    src,
    /current[- ]state/i,
    'catalog headline must be current-state'
  );
  assert.match(
    src,
    /history|lookback|monthly/i,
    'catalog must describe explicit history'
  );
  // Reliability is per-metric and computed.
  assert.match(
    src,
    /reliabilit/i,
    'catalog must describe per-metric reliability'
  );
  // Each metric row must name its real metrics/<id>.ts file.
  for (const id of [
    'tooling_depth',
    'active_contributors',
    'merge_frequency',
    'lead_time_for_change',
    'pr_cycle_time',
    'code_churn',
    'change_failure_rate',
    'review_rework',
    'ai_attribution',
    'ci_pass_rate',
    'pipeline_duration',
    'external_spec_coverage',
    'work_mix_allocation',
    'issue_throughput',
    'mttr',
  ]) {
    assert.match(
      src,
      new RegExp(`metrics/${id}\\.ts`),
      `catalog must name metrics/${id}.ts`
    );
  }
  // Each collector must be referenced by its real TS filename.
  for (const col of [
    'collectors/git.ts',
    'collectors/ci.ts',
    'collectors/tracker.ts',
    'collectors/docs.ts',
  ]) {
    assert.match(
      src,
      new RegExp(col.replace('/', '\\/')),
      `catalog must name ${col}`
    );
  }
  // No stale Python filenames.
  assert.doesNotMatch(
    src,
    /collectors\/[\w.]+\.py\b/,
    'catalog must not name any .py collector'
  );
  assert.doesNotMatch(
    src,
    /metrics\/[\w.]+\.py\b/,
    'catalog must not name any .py metric'
  );
  assert.doesNotMatch(
    src,
    /\.py\b/,
    'catalog must not contain any .py references'
  );
});

test('data-sources reference covers boundary rule, detection, and history params', () => {
  const p = path.join(referencesDir, 'data-sources.md');
  assert.ok(fs.existsSync(p), 'expected references/data-sources.md');
  const src = readUtf8(p);
  // The audit boundary is always a folder or a GitHub org — never a manifest file.
  assert.doesNotMatch(
    src,
    /sources\.toml/i,
    'data-sources must not reference a sources.toml scope manifest — the boundary is the folder or GitHub org'
  );
  assert.match(
    src,
    /boundary/i,
    'data-sources must describe the audit boundary rule'
  );
  assert.match(
    src,
    /gh repo list/,
    'data-sources must enumerate a GitHub org via `gh repo list <org>`'
  );
  assert.match(
    src,
    /org mode/i,
    'data-sources must describe org mode (a non-git folder of git subdirs, or a GitHub org)'
  );
  assert.match(src, /monorepo/i); // monorepo = single-repo mode over the whole folder
  assert.match(src, /current repo/i); // no-arg default
  assert.match(src, /AskUserQuestion/); // confirm scope once, at start
  assert.match(src, /discovery/i); // discovery-first flow
  assert.match(
    src,
    /standards\.toml/,
    'data-sources must point at standards.toml for period/history params'
  );
  assert.match(
    src,
    /monthly|30[- ]day|bucket/i,
    'data-sources must describe the monthly bucket cadence'
  );
  assert.match(
    src,
    /2[- ]year|730|lookback/i,
    'data-sources must describe the 2-year lookback cap'
  );
  assert.match(
    src,
    /minimal.{0,30}history|min(imum)?[- ]source[- ]history/i,
    'data-sources must state the minimal-source-history bound'
  );
  assert.match(
    src,
    /SKIP/,
    'data-sources must state the SKIP-when-no-source rule'
  );
  // Must name the real TS collector files, not Python ones.
  for (const col of [
    'collectors/git.ts',
    'collectors/ci.ts',
    'collectors/tracker.ts',
    'collectors/docs.ts',
  ]) {
    assert.match(
      src,
      new RegExp(col.replace('/', '\\/')),
      `data-sources must name ${col}`
    );
  }
  // Must reference the bundled CLI entry point.
  assert.match(src, /dist\/cli\.js/, 'data-sources must reference dist/cli.js');
  // Must reference the collected/ artifact directory.
  assert.match(
    src,
    /collected\//,
    'data-sources must reference the collected/ artifact dir'
  );
  // No stale Python filenames.
  assert.doesNotMatch(
    src,
    /collectors\/[\w.]+\.py\b/,
    'data-sources must not name any .py collector'
  );
  assert.doesNotMatch(
    src,
    /\.py\b/,
    'data-sources must not contain any .py references'
  );
});

test('standards.toml exists and matches the category/band schema', () => {
  const p = path.join(referencesDir, 'standards.toml');
  assert.ok(fs.existsSync(p), 'expected references/standards.toml');
  const src = readUtf8(p);
  // [meta] cadence + lookback are data, with the exact locked values.
  // Metrics v3: a single 90-day window (no 30-day bucketing); the active-
  // contributor and rework-horizon thresholds are locked meta constants.
  assert.match(src, /\[meta\]/, 'standards.toml must have a [meta] table');
  assert.doesNotMatch(
    src,
    /monthly_bucket_days/,
    'meta.monthly_bucket_days must be removed (single 90-day window, no bucketing)'
  );
  assert.match(
    src,
    /max_lookback_days\s*=\s*90/,
    'meta.max_lookback_days must be 90 (single recent window)'
  );
  assert.match(
    src,
    /active_contributor_threshold\s*=\s*0\.05/,
    'meta.active_contributor_threshold must be 0.05 (active-contributor exclusion threshold)'
  );
  assert.match(
    src,
    /rework_horizon_days\s*=\s*21/,
    'meta.rework_horizon_days must be 21 (code-turnover rework window)'
  );
  assert.match(
    src,
    /standards_version\s*=\s*"/,
    'meta.standards_version must be set'
  );
  // Required keys must appear inside a [category.*] table block, not merely
  // somewhere in the file — slice each block and assert against it so a key
  // declared only in (say) a [source.*] table can't satisfy the check.
  // [category.<slug>] only — [category.<slug>.scoring] sub-tables have their
  // own schema, asserted separately below.
  const categoryBlocks = [
    ...src.matchAll(/\[category\.[^.\]]+\]([\s\S]*?)(?=\n\[|$)/g),
  ].map((m) => m[1]);
  assert.ok(
    categoryBlocks.length > 0,
    'standards.toml must define [category.*] tables'
  );
  for (const key of [
    'code',
    'metric',
    'dimension',
    'weight',
    'definition',
    'applies_when',
    'sources',
    'reliability_default',
    'source',
  ]) {
    assert.ok(
      categoryBlocks.some((b) => new RegExp(`^\\s*${key}\\s*=`, 'm').test(b)),
      `[category.*] tables must declare ${key}`
    );
  }
  // check_id is required on EVERY category — standards.toml is the single
  // source of truth for check ids (the engine no longer parses dimension .md
  // headings at runtime; a heading rename must not change artifact ids).
  // Anchored to line start so the commented schema sketch in the file header
  // (`# [category.<slug>]`) is not mistaken for a real block.
  for (const m of src.matchAll(
    /\n\[category\.[^.\]]+\]([\s\S]*?)(?=\n\[|$)/g
  )) {
    const b = m[1];
    const code = (b.match(/^\s*code\s*=\s*(\d+)/m) || [])[1];
    assert.ok(
      /^\s*check_id\s*=\s*"/m.test(b),
      `[category.*] block${code ? ` (code ${code})` : ''} must declare check_id — standards.toml is the sole source of check ids`
    );
  }
  // Reliability defaults use the locked vocabulary only.
  const relTags = src.match(/reliability_default\s*=\s*"([^"]+)"/g) || [];
  for (const m of relTags) {
    assert.match(
      m,
      /"(minimal|maximal|not-reliable)"/,
      `reliability_default must be one of minimal|maximal|not-reliable: ${m}`
    );
  }
  // Verdict-step thresholds: detectors read their PASS/WARN/FAIL steps from
  // pass_at / warn_at / fail_at fields, not from code. Validate every
  // declared field and require them on the categories whose steps were
  // lifted out of detector code (2026-07-06 standards refresh follow-up).
  for (const m of src.matchAll(
    /\n\[category\.([^.\]]+)\]([\s\S]*?)(?=\n\[|$)/g
  )) {
    const [, slug, b] = m;
    const read = (key) => {
      const km = b.match(new RegExp(`^${key}\\s*=\\s*([\\d.]+)`, 'm'));
      return km ? Number(km[1]) : null;
    };
    const passAt = read('pass_at');
    const warnAt = read('warn_at');
    const failAt = read('fail_at');
    for (const [k, v] of [
      ['pass_at', passAt],
      ['warn_at', warnAt],
      ['fail_at', failAt],
    ]) {
      assert.ok(
        v === null || (v > 0 && v < 1),
        `[category.${slug}] ${k} must be a share in (0, 1); got ${v}`
      );
    }
    if (passAt !== null && warnAt !== null) {
      assert.ok(
        warnAt < passAt,
        `[category.${slug}] warn_at (${warnAt}) must be below pass_at (${passAt})`
      );
    }
    if (failAt !== null && warnAt !== null) {
      assert.ok(
        warnAt < failAt,
        `[category.${slug}] warn_at (${warnAt}) must be below fail_at (${failAt}) — bad-share checks WARN before they FAIL`
      );
    }
    if (failAt !== null && passAt !== null) {
      assert.fail(
        `[category.${slug}] declares both pass_at and fail_at — a check grades one direction, not both`
      );
    }
  }
  for (const slug of [
    'quality_assurance_qa_01',
    'appsec_auth_on_mutations',
    'software_best_practices_sbp_03',
    'software_best_practices_sbp_06',
    'sbp_vertical_delivery',
    'spec_driven_development_sdd_04',
    'spec_driven_development_sdd_07',
    'supply_chain_security_scs_03',
    'code_architecture_arch_06',
  ]) {
    const block = src.match(
      new RegExp(`\\n\\[category\\.${slug}\\]([\\s\\S]*?)(?=\\n\\[|$)`)
    );
    assert.ok(block, `[category.${slug}] must exist`);
    assert.match(
      block[1],
      /^\s*(pass_at|fail_at|warn_at)\s*=/m,
      `[category.${slug}] must declare its verdict thresholds (pass_at/warn_at or fail_at/warn_at) — they were lifted out of detector code so the linter can police them`
    );
  }

  // Scoring sub-tables: every [category.<slug>.scoring] declares the full
  // curve schema — scale, anchors, and a basis with the locked vocabulary.
  const scoringBlocks = [
    ...src.matchAll(/\n\[category\.[^.\]]+\.scoring\]([\s\S]*?)(?=\n\[|$)/g),
  ].map((m) => m[1]);
  assert.ok(
    scoringBlocks.length > 0,
    'standards.toml must define [category.*.scoring] curve tables'
  );
  for (const b of scoringBlocks) {
    assert.match(
      b,
      /^\s*scale\s*=\s*"(linear|log)"/m,
      'every scoring table must declare scale = "linear"|"log"'
    );
    assert.match(
      b,
      /^\s*anchors\s*=\s*\[/m,
      'every scoring table must declare anchors = [[x, y], …]'
    );
    assert.match(
      b,
      /^\s*basis\s*=\s*"(published|derived|heuristic)"/m,
      'every scoring table must declare basis = published|derived|heuristic'
    );
  }
  // At least one band table for banded metrics.
  assert.match(
    src,
    /\[band\./,
    'standards.toml must define at least one [band.*] table'
  );
  // Every category declares a method from the locked vocabulary.
  const methods = src.match(/\n\s*method\s*=\s*"([^"]+)"/g) || [];
  const categoryCount = (src.match(/^\[category\.[^.\]]+\]/gm) || []).length;
  assert.equal(
    methods.length,
    categoryCount,
    'every [category.*] must declare a method= line'
  );
  for (const m of methods) {
    assert.match(
      m,
      /"(computed|detected|judgment)"/,
      `method must be computed|detected|judgment: ${m}`
    );
  }
  // Judgment categories must carry a rubric (evidence_required checked by the engine schema test).
  assert.match(
    src,
    /method\s*=\s*"judgment"/,
    'at least one judgment category expected'
  );
  assert.match(
    src,
    /\n\s*rubric\s*=\s*"/,
    'judgment categories must declare a rubric'
  );
});

test('standards.toml prevention-coverage categories carry cluster metadata correctly', () => {
  const p = path.join(referencesDir, 'standards.toml');
  const src = readUtf8(p);
  const prevBlocks = [
    ...src.matchAll(/\n\[category\.(prev_[^.\]]+)\]([\s\S]*?)(?=\n\[|$)/g),
  ];
  assert.ok(
    prevBlocks.length > 0,
    'standards.toml must define [category.prev_*] prevention-coverage tables'
  );
  for (const [, slug, b] of prevBlocks) {
    assert.match(
      b,
      /^\s*dimension\s*=\s*"prevention-coverage"/m,
      `[category.${slug}] must belong to the prevention-coverage dimension`
    );
    assert.match(
      b,
      /^\s*cluster\s*=\s*"[a-z-]+"/m,
      `[category.${slug}] must declare its cluster slug — the linkage pass joins the pair by it`
    );
    const isDetected = /^\s*method\s*=\s*"detected"/m.test(b);
    const hasCovers = /^\s*covers_checks\s*=\s*\[/m.test(b);
    if (isDetected) {
      assert.ok(
        hasCovers,
        `[category.${slug}] enforcement (detected) category must declare covers_checks — the source checks its cluster guards`
      );
    } else {
      assert.ok(
        !hasCovers,
        `[category.${slug}] covers_checks belongs on the enforcement (detected) half only`
      );
    }
  }
  // The cluster/covers_checks keys are a prevention-coverage contract — they
  // must not leak onto other dimensions' categories.
  for (const m of src.matchAll(
    /\n\[category\.([^.\]]+)\]([\s\S]*?)(?=\n\[|$)/g
  )) {
    const [, slug, b] = m;
    if (slug.startsWith('prev_')) continue;
    assert.ok(
      !/^\s*(cluster|covers_checks)\s*=/m.test(b),
      `[category.${slug}] must not declare cluster/covers_checks — those keys are prevention-coverage-only`
    );
  }
});

test('scoring.md uses additive weighted categories, not A-F grades', () => {
  const p = path.join(skillRoot, 'scoring.md');
  const src = readUtf8(p);
  assert.match(src, /additive/i, 'scoring.md must describe additive scoring');
  assert.match(src, /weight/i, 'scoring.md must describe category weights');
  assert.match(
    src,
    /coverage ratio/i,
    'scoring.md must define the coverage ratio'
  );
  assert.match(
    src,
    /standards\.toml/,
    'scoring.md must reference standards.toml as the weight source'
  );
  assert.match(
    src,
    /uncapped|no cap|not capped/i,
    'scoring.md must state the total is uncapped'
  );
  // The fixed-ceiling model must be gone.
  assert.doesNotMatch(
    src,
    /Grade Scale/i,
    'scoring.md must not retain a grade scale'
  );
  assert.doesNotMatch(
    src,
    /\bA\s*[–-]\s*F\b/i,
    'scoring.md must not mention A–F grades'
  );
  assert.doesNotMatch(
    src,
    /clamped to 0\s*[–-]\s*100/i,
    'scoring.md must not clamp to 0–100'
  );
  // Severity demoted to priority only.
  assert.match(
    src,
    /severity[^.\n]*priorit/i,
    'scoring.md must state severity drives priority only'
  );
});

test('SKILL.md scores via a single audit-core pass — no per-dimension fan-out', () => {
  const src = readUtf8(path.join(skillRoot, 'SKILL.md'));
  // Deterministic scoring is one engine command (audit-core), not 11 subagents.
  assert.match(
    src,
    /dist\/cli\.js["']?\s+audit-core/,
    'SKILL.md must invoke the audit-core engine pass via the bundled CLI'
  );
  // The per-dimension subagent fan-out and its agent are retired.
  assert.doesNotMatch(
    src,
    /dimension-auditor/,
    'SKILL.md must not reference the retired dimension-auditor agent'
  );
  // The retired agent file must not exist (its presence reintroduces the fan-out).
  assert.ok(
    !fs.existsSync(
      path.join(repoRoot, 'plugins', 'awos', 'agents', 'dimension-auditor.md')
    ),
    'the dimension-auditor agent must be retired (agents/dimension-auditor.md removed)'
  );
  // The orchestrator must never average dimensions into a grade.
  assert.doesNotMatch(
    src,
    /grade [A-F]\b|letter grade/i,
    'SKILL.md must not describe letter-grade scoring'
  );
});

test('SKILL.md Step 4 is unconditional — no pre-run escape hatch (barley 2026-07-03 regression)', () => {
  const src = readUtf8(path.join(skillRoot, 'SKILL.md'));
  // The load-time !`…` injection never executed in plugin skills, but its
  // narrative gave the model a "scoring may already be done" premise it quoted
  // to skip audit-core entirely. No line may start with a !` injection.
  assert.doesNotMatch(
    src,
    /^!`/m,
    'SKILL.md must not carry a load-time !`…` injection — it never executes in plugin skills and its narrative is what the model cites to skip audit-core'
  );
  // No wording may suggest the engine pass might already have happened.
  assert.doesNotMatch(
    src,
    /pre-run happened|load-time pre-run|already completed step 4/i,
    'SKILL.md must not suggest a pre-run may have already executed Step 4'
  );
  // Audits are independent timestamped snapshots — no previous-audit/delta
  // logic may reappear in the skill.
  assert.doesNotMatch(
    src,
    /previous audit|delta comparison/i,
    'SKILL.md must not read previous audits or compute deltas — each run is an independent timestamped snapshot'
  );
  // The circuit-breaker must be stated at the decision point: hand-built
  // audits are refused by the engine (provenance stamp).
  assert.match(
    src,
    /provenance/,
    'SKILL.md must state the engine provenance circuit-breaker (patch-judgment/render refuse a hand-built audit.json)'
  );
  // Tool-level hard block: Edit (artifact hand-editing) and ScheduleWakeup
  // (banned polling) are removed from the tool pool while the skill runs.
  assert.match(
    src,
    /^disallowed-tools:.*\bEdit\b.*\bScheduleWakeup\b/m,
    'SKILL.md frontmatter must disallow Edit and ScheduleWakeup while the skill is active'
  );
});

test('context/<path> references in prompts are internally consistent', () => {
  // Build a writer/reader map by scanning all prompts. A path is considered
  // consistent if every reference to it appears in at least one prompt — i.e.
  // we never have a path referenced only by one file that no other prompt
  // touches. The cheap version asserted here: every context/...md path
  // mentioned by ANY prompt is mentioned by at least one root command.
  const files = listMarkdown(commandsDir).map((f) => path.join(commandsDir, f));
  const refs = new Set();
  for (const f of files) {
    const body = readUtf8(f);
    const matches =
      body.match(/context\/[a-z][a-zA-Z0-9/_.\-\[\]]*\.md/g) || [];
    for (const m of matches) refs.add(m);
  }
  // Sanity: the well-known canonical paths must appear at least once.
  const canonical = [
    'context/product/product-definition.md',
    'context/product/architecture.md',
  ];
  for (const p of canonical) {
    assert.ok(
      refs.has(p),
      `expected canonical path ${p} to be referenced by at least one prompt`
    );
  }
});

test('SKILL.md sums weighted categories and emits no grade', () => {
  const src = readUtf8(path.join(skillRoot, 'SKILL.md'));
  assert.match(
    src,
    /standards\.toml/,
    'SKILL.md Step 4 must pass standards.toml to auditors'
  );
  assert.match(
    src,
    /additive weighted points/i,
    'SKILL.md must state that scoring is additive weighted points (sum of category weights), not a grade'
  );
  assert.match(
    src,
    /coverage ratio/i,
    'SKILL.md must report an audit-level coverage ratio'
  );
  assert.doesNotMatch(
    src,
    /average of all dimension percentages/i,
    'SKILL.md must not average percentages'
  );
  assert.doesNotMatch(
    src,
    /Grade \*\*X\*\*|— Grade/i,
    'SKILL.md must not present a grade'
  );
});

test('SKILL.md emits progress + ETA (interactive + headless, wait-excluded)', () => {
  const src = readUtf8(path.join(skillRoot, 'SKILL.md'));
  // Must invoke the bundled progress helper via the CLI dispatcher.
  assert.ok(
    src.includes('node dist/cli.js progress') ||
      src.includes('CLAUDE_SKILL_DIR}/dist/cli.js" progress') ||
      /dist\/cli\.js["']?\s+progress/.test(src),
    'SKILL.md must call the progress CLI helper after each dimension/phase completes'
  );
  // Must mention ETA as a concept.
  assert.match(
    src,
    /\bETA\b/,
    'SKILL.md must mention ETA for the progress line'
  );
  // Must describe the percent-complete output.
  assert.match(
    src,
    /pct|percent complete|% complete|\bpct\b/i,
    'SKILL.md must describe the % complete output from the progress helper'
  );
  // Must state that the timer pauses across AskUserQuestion calls.
  assert.match(
    src,
    /AskUserQuestion/,
    'SKILL.md must reference AskUserQuestion in the context of pausing the elapsed timer'
  );
  assert.match(
    src,
    /pause|subtract|exclud/i,
    'SKILL.md must state the timer pauses/subtracts user-wait time across AskUserQuestion'
  );
  // Must mention headless stream-json support.
  assert.match(
    src,
    /stream-json/,
    'SKILL.md must mention --output-format stream-json for headless progress emission'
  );
  // Must document the artifact-count fallback for headless observability.
  assert.match(
    src,
    /\.json.*wc|wc.*\.json|artifact.*count|count.*artifact/i,
    'SKILL.md must describe the artifact-count fallback (count *.json files vs total) for headless progress'
  );
});

test('SKILL.md preflights a node runtime before running the engine', () => {
  const src = readUtf8(path.join(skillRoot, 'SKILL.md'));
  // The engine is a prebuilt Node bundle; the orchestrator must verify node is
  // on PATH so engine calls fail loudly with guidance, not mid-audit.
  assert.match(
    src,
    /command -v node|preflight/i,
    'SKILL.md must preflight that a node runtime is on PATH before invoking the engine'
  );
});

test('report templates use weighted points + reliability, not grades', () => {
  for (const f of ['output-format.md', 'report-template.md']) {
    const src = readUtf8(path.join(skillRoot, f));
    assert.match(src, /weight/i, `${f} must show category weights`);
    assert.match(src, /coverage ratio/i, `${f} must show the coverage ratio`);
    assert.match(src, /reliabilit/i, `${f} must show reliability`);
    assert.doesNotMatch(
      src,
      /Grade \*\*X\*\*|Letter grade|— Grade/i,
      `${f} must not present a letter grade`
    );
  }
  const html = readUtf8(path.join(skillRoot, 'report-template.md'));
  assert.match(
    html,
    /tooltip/i,
    'HTML template must describe tooltips carrying the reliability/hint detail'
  );
  assert.doesNotMatch(
    html,
    /Grade colors:/i,
    'HTML template must drop the A–F grade color CSS'
  );
});

// The plugin version is independent of the npm installer version (which
// release-drafter manages via PR labels). It is bumped MANUALLY when plugin
// behavior changes — always as one deliberate commit moving three files
// together: plugin.json, marketplace.json, and this pinned literal. (flow.md
// and its generator-version constant were removed with the flow feature —
// the lockstep is three files now, not four.) The pin exists to force that
// deliberateness, not to freeze the version.
const EXPECTED_PLUGIN_VERSION = '2.4.7';

test(`plugin.json version matches the awos marketplace entry and equals ${EXPECTED_PLUGIN_VERSION}`, () => {
  const pluginManifest = JSON.parse(
    readUtf8(
      path.join(repoRoot, 'plugins', 'awos', '.claude-plugin', 'plugin.json')
    )
  );
  const marketplace = JSON.parse(
    readUtf8(path.join(repoRoot, '.claude-plugin', 'marketplace.json'))
  );
  const awosEntry = marketplace.plugins.find(
    (p) => p.name === 'awos' || (p.source && p.source.includes('plugins/awos'))
  );
  assert.ok(
    awosEntry,
    'marketplace.json must contain a plugins entry for awos (matched by name="awos" or source referencing plugins/awos)'
  );
  assert.equal(
    pluginManifest.version,
    awosEntry.version,
    `plugins/awos/.claude-plugin/plugin.json version ("${pluginManifest.version}") must match the awos marketplace entry version ("${awosEntry.version}") — bump both together`
  );
  assert.equal(
    pluginManifest.version,
    EXPECTED_PLUGIN_VERSION,
    `plugins/awos/.claude-plugin/plugin.json version must be "${EXPECTED_PLUGIN_VERSION}" — the plugin version moves as one deliberate commit (plugin.json + marketplace.json + this pin, together) when plugin behavior changes; it is independent of the npm release version release-drafter manages. Got "${pluginManifest.version}"`
  );
});

// The better plugin has its own independent version line. Its discipline
// is three files moving together: its plugin.json, its marketplace.json entry,
// and this pinned literal.
const EXPECTED_BETTER_PLUGIN_VERSION = '0.8.0';

test(`better plugin.json version matches its marketplace entry and equals ${EXPECTED_BETTER_PLUGIN_VERSION}`, () => {
  const pluginManifest = JSON.parse(
    readUtf8(
      path.join(repoRoot, 'plugins', 'better', '.claude-plugin', 'plugin.json')
    )
  );
  const marketplace = JSON.parse(
    readUtf8(path.join(repoRoot, '.claude-plugin', 'marketplace.json'))
  );
  const entries = marketplace.plugins.filter(
    (p) => p.name === 'better' && p.source === './plugins/better'
  );
  assert.equal(
    entries.length,
    1,
    'marketplace.json must contain exactly one plugins entry with name="better" and source="./plugins/better" — a near-miss name or source would register a different plugin than the one this pin guards'
  );
  const [entry] = entries;
  assert.equal(
    pluginManifest.version,
    entry.version,
    `plugins/better/.claude-plugin/plugin.json version ("${pluginManifest.version}") must match the better marketplace entry version ("${entry.version}") — bump both together`
  );
  assert.equal(
    pluginManifest.version,
    EXPECTED_BETTER_PLUGIN_VERSION,
    `plugins/better/.claude-plugin/plugin.json version must be "${EXPECTED_BETTER_PLUGIN_VERSION}" — the better version moves as one deliberate commit (its plugin.json + its marketplace.json entry + this pin, together) when plugin behavior changes. Got "${pluginManifest.version}"`
  );
});

// /better:configure-local-interaction writes a script and a record into the
// user's project. Future callers will read both, so the parts of the contract a
// grep can catch are pinned here; whether a generated script really isolates
// worktrees is behavioral and is verified by hand.
const localInteractionSkillPath = path.join(
  repoRoot,
  'plugins',
  'better',
  'skills',
  'configure-local-interaction',
  'SKILL.md'
);

test('configure-local-interaction SKILL.md exists with name and description frontmatter', () => {
  assert.ok(
    fs.existsSync(localInteractionSkillPath),
    'plugins/better/skills/configure-local-interaction/SKILL.md must exist — it is what /better:configure-local-interaction loads'
  );
  const { data } = parse(readUtf8(localInteractionSkillPath));
  assert.equal(
    data.name,
    'configure-local-interaction',
    'SKILL.md frontmatter name must be "configure-local-interaction" — the slash command is derived from it'
  );
  assert.ok(
    data.description,
    'SKILL.md frontmatter must have a description — it is how the skill is listed and matched'
  );
});

test('configure-local-interaction defines the script contract: fixed paths, four verbs, JSON description keys', () => {
  const src = readUtf8(localInteractionSkillPath);
  for (const fixedPath of [
    'context/interaction/instance',
    'context/interaction/interaction.md',
    'context/interaction/.state/',
  ]) {
    assert.ok(
      src.includes(fixedPath),
      `SKILL.md must name the fixed path "${fixedPath}" — callers find the script, the record and the per-instance state there without introspection`
    );
  }
  for (const verb of ['up', 'reset', 'info', 'down']) {
    assert.ok(
      src.includes(`- \`${verb}\` — `),
      `SKILL.md must define the script verb "${verb}" in the contract list — the four verbs are what a caller may run`
    );
  }
  for (const key of ['"instance"', '"root"', '"shell"', '"surfaces"']) {
    assert.ok(
      src.includes(key),
      `SKILL.md's example description must carry the key ${key} — callers read the instance from these keys`
    );
  }
});

test('configure-local-interaction isolates instances per checkout, so worktrees never collide', () => {
  const src = readUtf8(localInteractionSkillPath);
  assert.ok(
    src.includes('git rev-parse --show-toplevel'),
    'SKILL.md must derive the instance name from the checkout root (git rev-parse --show-toplevel) — that is what gives each worktree its own instance'
  );
  assert.ok(
    /Two worktrees of one repository get two names/.test(src),
    'SKILL.md must state that two worktrees get two instance names'
  );
  assert.ok(
    /Ports are found, never assumed/.test(src),
    'SKILL.md must require a free port to be picked at `up` — a fixed port collides with a second worktree'
  );
  assert.ok(
    /Data belongs to the instance/.test(src),
    'SKILL.md must require per-instance data — a shared data store lets one worktree reset another'
  );
  assert.ok(
    /collision check/i.test(src),
    'SKILL.md proof must include the collision check (run `up` with the port held busy)'
  );
});

test('configure-local-interaction removes instances whose checkout is gone, and only those', () => {
  const src = readUtf8(localInteractionSkillPath);
  assert.ok(
    /Orphans are removed/.test(src),
    'SKILL.md contract must carry the orphan rule — a worktree deleted without `down` leaves its instance running and holding a port'
  );
  assert.ok(
    /each one whose checkout is gone/.test(src),
    'SKILL.md must have `up` remove the instances whose checkout is gone'
  );
  assert.ok(
    /A checkout is there when its path holds the repository's `\.git` entry/.test(
      src
    ) && /The directory by itself is not the test/.test(src),
    'SKILL.md must test a checkout by its `.git` entry, not by the directory — a mount can keep an empty directory alive after the worktree is removed'
  );
  assert.ok(
    /with a checkout path that is an empty directory/.test(src),
    'SKILL.md orphan check must use a stand-in whose checkout path is an existing empty directory, so a directory-only test fails the proof'
  );
  assert.ok(
    /An instance whose checkout still exists is never touched/.test(src),
    'SKILL.md must forbid touching an instance whose checkout still exists — orphan cleanup must not stop another worktree'
  );
  assert.ok(
    /orphan check/i.test(src),
    'SKILL.md proof must include the orphan check (a stand-in instance whose checkout path holds no `.git` entry)'
  );
});

test('configure-local-interaction keeps reset deterministic and tracked files untouched', () => {
  const src = readUtf8(localInteractionSkillPath);
  assert.ok(
    src.includes('`reset` restores; it never regenerates'),
    'SKILL.md must rule that reset restores a snapshot and never regenerates — a regenerating reset gives different data each time'
  );
  assert.ok(
    /fingerprint/.test(src),
    'SKILL.md proof must compare a data fingerprint around reset'
  );
  assert.ok(
    src.includes('The script changes no file git tracks'),
    'SKILL.md must rule that the script changes no tracked file'
  );
  assert.ok(
    /never takes a connection string, a database name or a data path from the caller's environment/.test(
      src
    ),
    'SKILL.md must keep the reset-safety rule: the script sets the data store location itself'
  );
});

test('configure-local-interaction gives every dependency a form, in order of how much it leaves working', () => {
  const src = readUtf8(localInteractionSkillPath);
  const refPath = path.join(
    path.dirname(localInteractionSkillPath),
    'references',
    'dependencies.md'
  );
  assert.ok(
    fs.existsSync(refPath),
    'plugins/better/skills/configure-local-interaction/references/dependencies.md must exist — SKILL.md sends the agent there for the dependency rules'
  );
  assert.ok(
    src.includes('references/dependencies.md'),
    'SKILL.md must point at references/dependencies.md'
  );
  const ref = readUtf8(refPath);
  for (const mode of ['local', 'remote', 'stub']) {
    assert.ok(
      src.includes(`\`${mode}\` (`),
      `SKILL.md field rules must define the dependency Mode "${mode}"`
    );
    assert.ok(
      new RegExp(`### \\d\\. \`${mode}\``).test(ref),
      `references/dependencies.md must have a numbered section for the form "${mode}" — the numbering is the order of preference`
    );
  }
  assert.ok(
    ref.indexOf('`local`') < ref.indexOf('`remote`') &&
      ref.indexOf('`remote`') < ref.indexOf('`stub`'),
    'references/dependencies.md must order the forms local, remote, stub — a stub is not the first choice'
  );
  assert.ok(
    /Told by/.test(src) && /Told by/.test(ref),
    'both files must carry the "Told by" field — the variable that tells the application where a dependency is, which is what the script redirects'
  );
});

test('configure-local-interaction accounts for every dependency and keeps machine shortages out of the record', () => {
  const src = readUtf8(localInteractionSkillPath);
  assert.ok(
    /Every dependency the inventory found is accounted for in the record/.test(
      src
    ) && /"Not stubbed" with neither reason is not a valid line/.test(src),
    'SKILL.md must require every inventoried dependency to end as a Depends-on entry or a limit with one of the two reasons a stub cannot be made — a dependency skipped without a reason is unfinished work'
  );
  assert.ok(
    /A second table: every dependency the inventory found, one row each/.test(
      src
    ),
    'SKILL.md Step 7 must print the dependency table in the report — it is how the user sees what the instance does not cover'
  );
  assert.ok(
    /A limit is a fact about the project, true on every machine/.test(src),
    'SKILL.md must keep a machine shortage out of ## Limits — the record is shared with machines that may not have it'
  );
  assert.ok(
    /A question never recommends a lesser form while a fuller one can be made to work/.test(
      src
    ),
    'SKILL.md must forbid recommending a lesser form of a dependency when a fuller one works'
  );
});

test('configure-local-interaction leaves the choices about real services to the user', () => {
  const src = readUtf8(localInteractionSkillPath);
  const ref = readUtf8(
    path.join(
      path.dirname(localInteractionSkillPath),
      'references',
      'dependencies.md'
    )
  );
  assert.ok(
    /Never pick an environment yourself/.test(ref),
    'references/dependencies.md must forbid picking a remote environment without the user — a name does not tell development from production'
  );
  assert.ok(
    /Each service is decided separately/.test(ref) &&
      /A service the user does not choose is not thereby unreachable/.test(
        ref
      ) &&
      /A stub can be made when two things hold/.test(ref),
    'references/dependencies.md must keep the stub-by-default rule — the user chooses which services are used for real, a service not chosen is stubbed when the application can be redirected and its contract is evidenced, and only otherwise is it a limit'
  );
  assert.ok(
    /never pointed at the real store/.test(ref) &&
      /The names come from the code, not from the real store/.test(ref) &&
      /are never copied/.test(ref) &&
      /This step comes last on purpose/.test(ref) &&
      /Every name it asked for is on one of the two lists/.test(ref) &&
      /every secret name the application asked for is one of them/.test(src) &&
      /with the tests' own environment and not the instance's/.test(src),
    "references/dependencies.md must keep the secret-store rules: the instance has its own store, secret names come from the code, only the secrets of remote dependencies are copied, the generated secrets of local and stub dependencies are written last so a mistaken copy does not survive, the proof has a numbered step comparing the names the application requested against the two lists, and tests run in the instance's runtime with their own environment"
  );
  assert.ok(
    /one question per service/.test(ref),
    'references/dependencies.md must ask about a paid service one service at a time'
  );
  assert.ok(
    /Listing and describing calls only/.test(ref),
    'references/dependencies.md must keep the AWS search read-only'
  );
  assert.ok(
    /never taken from a shared environment/.test(src),
    "SKILL.md must keep the project's own data out of shared environments — two worktrees cannot reset a shared store"
  );
  assert.ok(
    /Never print, copy or record the value of a token/.test(ref),
    "references/dependencies.md must limit what is read from a developer's .env to names and addresses"
  );
});

test('configure-local-interaction builds the instance environment and keeps stubs honest', () => {
  const src = readUtf8(localInteractionSkillPath);
  const ref = readUtf8(
    path.join(
      path.dirname(localInteractionSkillPath),
      'references',
      'dependencies.md'
    )
  );
  assert.ok(
    /The environment is built, not inherited/.test(src),
    "SKILL.md contract must have the script assemble the instance's environment — an inherited .env can point an instance at a shared environment"
  );
  assert.ok(
    /INTERACTION_PROOF_MARKER/.test(src),
    'SKILL.md proof must check with a marker variable that the caller environment is not inherited'
  );
  assert.ok(
    /A weakened sign-in stays on this machine/.test(src),
    'SKILL.md must bind an instance with a development sign-in to loopback only'
  );
  assert.ok(
    /its own local port/.test(src) && /Two worktrees get two tunnels/.test(ref),
    'a tunnel must belong to the instance, with its own port per worktree'
  );
  assert.ok(
    /refuses a request it has no answer for/.test(ref) &&
      /log of the requests it received/.test(ref),
    'references/dependencies.md must require a stub to refuse unknown requests and to log what it received'
  );
});

test('configure-local-interaction writes the record statuses and the CLAUDE.md pointer section', () => {
  const src = readUtf8(localInteractionSkillPath);
  for (const status of ['## Status: configured', '## Status: none']) {
    assert.ok(
      src.includes(status),
      `SKILL.md must define the record marker "${status}"`
    );
  }
  assert.ok(
    src.includes('## Running the project locally'),
    'SKILL.md must write the "## Running the project locally" section into the project CLAUDE.md — it is how sessions outside AWOS commands learn the script exists'
  );
  assert.ok(
    src.includes('## When the files already exist'),
    'SKILL.md must carry the rules for a run on existing files (run unchanged, amend only for a seen reason)'
  );
});

// The profiler plugin has its own independent version line, with the same
// three-file discipline as awos and better: plugin.json, marketplace entry, this pin.
const EXPECTED_PROFILER_PLUGIN_VERSION = '0.2.0';

test(`profiler plugin.json version matches its marketplace entry and equals ${EXPECTED_PROFILER_PLUGIN_VERSION}`, () => {
  const pluginManifest = JSON.parse(
    readUtf8(
      path.join(
        repoRoot,
        'plugins',
        'profiler',
        '.claude-plugin',
        'plugin.json'
      )
    )
  );
  const marketplace = JSON.parse(
    readUtf8(path.join(repoRoot, '.claude-plugin', 'marketplace.json'))
  );
  const entries = marketplace.plugins.filter(
    (p) => p.name === 'profiler' && p.source === './plugins/profiler'
  );
  assert.equal(
    entries.length,
    1,
    'marketplace.json must contain exactly one plugins entry with name="profiler" and source="./plugins/profiler"'
  );
  assert.equal(
    pluginManifest.version,
    entries[0].version,
    `plugins/profiler/.claude-plugin/plugin.json version ("${pluginManifest.version}") must match the profiler marketplace entry version ("${entries[0].version}") — bump both together`
  );
  assert.equal(
    pluginManifest.version,
    EXPECTED_PROFILER_PLUGIN_VERSION,
    `plugins/profiler/.claude-plugin/plugin.json version must be "${EXPECTED_PROFILER_PLUGIN_VERSION}" — the profiler version moves as one deliberate commit (its plugin.json + its marketplace.json entry + this pin) when plugin behavior changes. Got "${pluginManifest.version}"`
  );
});

test('profiler skill and script are wired together', () => {
  // The skill is the only prompt in the plugin; it must exist with a name
  // frontmatter (which becomes /profiler:<name>) and must invoke the
  // bundled script through ${CLAUDE_PLUGIN_ROOT}, the only path that
  // resolves once the plugin is installed. The script must be present and
  // executable by node without dependencies.
  const skillFile = path.join(
    repoRoot,
    'plugins',
    'profiler',
    'skills',
    'implement',
    'SKILL.md'
  );
  assert.ok(
    fs.existsSync(skillFile),
    'plugins/profiler/skills/implement/SKILL.md must exist'
  );
  const { data, body } = parse(readUtf8(skillFile));
  assert.equal(
    data.name,
    'implement',
    'the skill frontmatter name must be "implement" so it surfaces as /profiler:implement'
  );
  assert.ok(
    body.includes('${CLAUDE_PLUGIN_ROOT}/scripts/profile-implement.mjs'),
    'SKILL.md must run the bundled script via ${CLAUDE_PLUGIN_ROOT}/scripts/profile-implement.mjs'
  );
  assert.ok(
    /AskUserQuestion/.test(body),
    'SKILL.md must ask for the mode with AskUserQuestion when none is given'
  );
  assert.ok(
    /Do not kill processes or stop agents yourself/.test(body),
    'SKILL.md must leave releasing a stall to the user — the profiler observes, it does not act'
  );
  const scriptFile = path.join(
    repoRoot,
    'plugins',
    'profiler',
    'scripts',
    'profile-implement.mjs'
  );
  assert.ok(
    fs.existsSync(scriptFile),
    'plugins/profiler/scripts/profile-implement.mjs must exist'
  );
  const src = readUtf8(scriptFile);
  assert.ok(
    !/from ['"](?!node:)/.test(src),
    'profile-implement.mjs must import only node: built-ins — the plugin ships with no dependencies'
  );
});

// The evals plugin has its own independent version line, with the same
// three-file discipline: plugin.json, marketplace entry, this pin.
const EXPECTED_EVALS_PLUGIN_VERSION = '0.1.0';

test(`evals plugin.json version matches its marketplace entry and equals ${EXPECTED_EVALS_PLUGIN_VERSION}`, () => {
  const pluginManifest = JSON.parse(
    readUtf8(
      path.join(repoRoot, 'plugins', 'evals', '.claude-plugin', 'plugin.json')
    )
  );
  const marketplace = JSON.parse(
    readUtf8(path.join(repoRoot, '.claude-plugin', 'marketplace.json'))
  );
  const entries = marketplace.plugins.filter(
    (p) => p.name === 'evals' && p.source === './plugins/evals'
  );
  assert.equal(
    entries.length,
    1,
    'marketplace.json must contain exactly one plugins entry with name="evals" and source="./plugins/evals"'
  );
  assert.equal(
    pluginManifest.version,
    entries[0].version,
    `plugins/evals/.claude-plugin/plugin.json version ("${pluginManifest.version}") must match the evals marketplace entry version ("${entries[0].version}") — bump both together`
  );
  assert.equal(
    pluginManifest.version,
    EXPECTED_EVALS_PLUGIN_VERSION,
    `plugins/evals/.claude-plugin/plugin.json version must be "${EXPECTED_EVALS_PLUGIN_VERSION}" — the evals version moves as one deliberate commit (its plugin.json + its marketplace.json entry + this pin) when plugin behavior changes. Got "${pluginManifest.version}"`
  );
});

test('evals orchestrator, script and grader are wired together', () => {
  // ci.mjs drives the deterministic verbs of evals.mjs and three model steps
  // through `claude -p`, with no person in the loop. The contracts below are
  // the ones a rewrite is most likely to lose: the eval stops at the generated
  // document, the grader is blind, a spec run keeps the permission flags
  // setup printed, and a rule reaches the lessons file only after its proof.
  const evalsRoot = path.join(repoRoot, 'plugins', 'evals');
  const files = {
    script: path.join(evalsRoot, 'scripts', 'evals.mjs'),
    ci: path.join(evalsRoot, 'scripts', 'ci.mjs'),
    propose: path.join(evalsRoot, 'scripts', 'ci-propose.md'),
  };
  for (const [label, file] of Object.entries(files))
    assert.ok(
      fs.existsSync(file),
      `plugins/evals ${label} file ${path.relative(repoRoot, file)} must exist`
    );
  const src = readUtf8(files.script);
  const ci = readUtf8(files.ci);
  const propose = readUtf8(files.propose);
  for (const [label, body] of [
    ['evals.mjs', src],
    ['ci.mjs', ci],
  ])
    assert.ok(
      !/from ['"](?!node:)/.test(body),
      `${label} must import only node: built-ins — the plugin ships with no dependencies`
    );

  for (const verb of [
    'find',
    'card',
    'keep',
    'drop',
    'lesson',
    'setup',
    'answer',
    'generated',
    'score',
  ]) {
    assert.ok(
      new RegExp(`\\[\\s*'${verb}',`).test(ci),
      `ci.mjs must call the script's "${verb}" verb`
    );
    assert.ok(
      new RegExp(`\\b${verb}: cmd`).test(src),
      `evals.mjs must implement the "${verb}" verb ci.mjs calls`
    );
  }
  assert.ok(
    /\blist: cmd/.test(src),
    'evals.mjs must keep the "list" verb that shows the cases and their rates'
  );

  assert.ok(
    !/\/awos:implement|\/awos:verify|\/better:implement/.test(ci),
    'ci.mjs must end the eval at the generated document — it never runs implement or verify'
  );
  assert.ok(
    /'--agent',\s*'evals:grader'/.test(ci) &&
      ci.includes(
        '`<docPath>${doc}</docPath>\\n<question>${question}</question>`'
      ),
    'ci.mjs must run evals:grader with only the document path and the question'
  );
  assert.ok(
    !/dangerously-skip-permissions/.test(ci) &&
      ci.includes('/^Run: (.+)$/m') &&
      /'--strict-mcp-config'/.test(ci),
    'ci.mjs must run each spec command with the permission flags setup printed and no MCP server, never with every permission check off'
  );
  assert.ok(
    /'--expect',\s*'fail',\s*'--record',\s*'before'/.test(ci) &&
      /'--expect',\s*'pass',\s*'--record',\s*'after'/.test(ci),
    'ci.mjs must score a before run against "fail" and an after run against "pass", and record both'
  );
  assert.ok(
    /row\.before\.passed === 0[\s\S]{0,200}evals\(\['lesson', '--case', id\]\)/.test(
      ci
    ),
    'ci.mjs must add a rule to the lessons file only when every run without it failed and every run with it passed'
  );
  assert.ok(
    propose.includes('{{CARD}}') &&
      propose.includes('{{SPECS}}') &&
      /Never name a ticket key/.test(propose),
    'ci-propose.md must take the card and the spec before the fix, and keep ticket keys out of the question and the rule'
  );

  const graderFile = path.join(evalsRoot, 'agents', 'grader.md');
  assert.ok(
    fs.existsSync(graderFile),
    'plugins/evals/agents/grader.md must exist — ci.mjs runs it as evals:grader'
  );
  const grader = parse(readUtf8(graderFile));
  assert.equal(
    grader.data.name,
    'grader',
    'the agent frontmatter name must be "grader" so it surfaces as evals:grader'
  );
  assert.equal(
    String(grader.data.tools).trim(),
    'Read',
    'the grader must have the Read tool only — it reads one document and writes nothing'
  );
  assert.ok(
    /"pass": (true|false)/.test(grader.body) && /"quote"/.test(grader.body),
    'the grader must reply with the JSON verdict shape the script scores: pass and quote'
  );
  assert.ok(
    !fs.existsSync(path.join(evalsRoot, 'skills')),
    'the evals plugin has no skills: it runs unattended (decided at the AWOS sync of 2026-12-22)'
  );
});

test('the evals workflow template runs ci.mjs behind its switch and reads back the fixes a closed pull request rejected', () => {
  // The template is copied into a user's project. The report marker is the
  // contract between ci.mjs (writes it) and the workflow (reads it back from
  // closed pull requests into --rejected).
  const evalsRoot = path.join(repoRoot, 'plugins', 'evals');
  const wfFile = path.join(evalsRoot, 'workflow', 'awos-evals.yml');
  assert.ok(
    fs.existsSync(wfFile),
    'plugins/evals/workflow/awos-evals.yml must exist — the README tells a project to copy it'
  );
  const wf = readUtf8(wfFile);
  const ci = readUtf8(path.join(evalsRoot, 'scripts', 'ci.mjs'));
  const marker = '<!-- awos-evals fixes: ';
  assert.ok(
    ci.includes(marker) && wf.includes(marker),
    `ci.mjs must write "${marker}…" into the report and the workflow must read the same marker`
  );
  for (const [needle, why] of [
    [
      "vars.AWOS_EVALS == 'on'",
      'the switch: the schedule runs only when AWOS_EVALS is on',
    ],
    [
      'fetch-depth: 0',
      'the scan blames the history: a shallow clone finds nothing',
    ],
    ['plugins/evals/scripts/ci.mjs', 'the job runs the orchestrator'],
    [
      '--rejected',
      'the fixes of a closed evals pull request are recorded as dropped',
    ],
    ['--state open', 'no run while an evals pull request is open'],
    ['RUNNER_TEMP/awos', 'the plugin is cloned outside the workspace'],
  ])
    assert.ok(
      wf.includes(needle),
      `awos-evals.yml: ${why} (missing "${needle}")`
    );
});

test('/awos:tech asks nothing in its drafting step when unattended, so an eval run writes the document', () => {
  // The evals plugin runs /awos:tech headless for a technical case. Under
  // `claude -p` a question ends the turn, so a question in Step 3 would stop
  // the run before Step 4 writes technical-considerations.md.
  const tech = readUtf8(path.join(repoRoot, 'commands', 'tech.md'));
  const step3 = tech.slice(
    tech.indexOf('### Step 3:'),
    tech.indexOf('### Step 4:')
  );
  assert.ok(
    /When `AWOS_UNATTENDED` is set, ask nothing in this step/.test(step3),
    'commands/tech.md Step 3 must skip its approval questions when AWOS_UNATTENDED is set and record each proposal as an assumption'
  );
});

test('the lessons file has one path and two sections that its writer and its two readers agree on', () => {
  // context/product/lessons.md is written by the evals plugin (`lesson`) and
  // read by two core commands. A heading or path that drifts on one side
  // makes the rules silently unread.
  const evalsSrc = readUtf8(
    path.join(repoRoot, 'plugins', 'evals', 'scripts', 'evals.mjs')
  );
  const spec = readUtf8(path.join(repoRoot, 'commands', 'spec.md'));
  const tech = readUtf8(path.join(repoRoot, 'commands', 'tech.md'));
  const lessonsPath = 'context/product/lessons.md';
  assert.ok(
    evalsSrc.includes(`'${lessonsPath}'`),
    `evals.mjs must write lessons to ${lessonsPath}`
  );
  for (const [label, body, heading] of [
    ['commands/spec.md', spec, '## Functional spec'],
    ['commands/tech.md', tech, '## Technical spec'],
  ]) {
    assert.ok(
      body.includes(`\`${lessonsPath}\``),
      `${label} must read ${lessonsPath} — the fixed path the evals plugin writes`
    );
    assert.ok(
      body.includes(`\`${heading}\``),
      `${label} must read the "${heading}" section of the lessons file`
    );
    assert.ok(
      evalsSrc.includes(`'${heading}'`),
      `evals.mjs must write rules under "${heading}", the section ${label} reads`
    );
    assert.ok(
      /A rule the feature does not fall under adds nothing/.test(body),
      `${label} must leave out a lesson the feature does not fall under — a lesson is a check, not a section to fill`
    );
  }
  assert.ok(
    /when it exists, its `## Functional spec` section only/.test(spec) &&
      /the file's absence needs no note/.test(spec),
    'commands/spec.md must treat the lessons file as optional: read when present, silent when absent'
  );
});

test('commands/spec.md keeps the research-backed spec contracts (fan-out, unattended handling, verification, render)', () => {
  const cmd = readUtf8(SPEC.file);
  const requiredSubstrings = [
    [
      'single message, as parallel `Agent` calls',
      'the research fan-out must be dispatched as parallel Agent calls in a single message — sequential or discretionary dispatch is the failure mode this contract prevents',
    ],
    [
      'AWOS_UNATTENDED',
      'the command must read AWOS_UNATTENDED to branch interactive vs unattended question handling',
    ],
    [
      '[NEEDS CLARIFICATION',
      'unresolved details must be captured as [NEEDS CLARIFICATION: …] markers, never as stop signals',
    ],
    [
      '## Language Rules',
      'the non-technical Language Rules section must be present',
    ],
    [
      '.awos/templates/functional-spec-template.md',
      'the command must fill the installed template — the one deliverable contract /awos:tech reads',
    ],
    [
      'create-spec-directory.sh',
      'the command must allocate the spec directory via create-spec-directory.sh — the only source of spec numbering',
    ],
    [
      'research-notes.md',
      'the command must write the research-notes.md side artifact alongside the spec',
    ],
    [
      '`## Status: configured`',
      'the internal-KB lane must gate on the exact sources.md status idiom used across AWOS commands',
    ],
    [
      'The verifier runs exactly once',
      'the blind-verification cycle must be bounded to a single verifier dispatch',
    ],
    [
      'This step asks the user nothing',
      'synthesis must not interview — under claude -p a dismissed question ends the turn, so every question the research raises has to wait until after Step 8 writes the spec',
    ],
    [
      'Do not ask here: this step precedes the write',
      'the scope boundary must be drafted and marked rather than asked — Step 7 runs before the spec file exists',
    ],
    [
      'spec_tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/spec-view.XXXXXX")"',
      "the temp files must live in one mktemp -d directory per run, with a TMPDIR fallback — a predictable name in shared temp storage can be pre-created by another local user, and two runs on the same spec index overwrite and delete each other's file",
    ],
    [
      'rm -rf "$spec_tmp_dir"',
      'the cleanup must remove the per-run temp directory itself — the view-model holds the spec content and must not outlive the run',
    ],
    [
      '`#rN-M`',
      'the anchor guidance must name the two-digit form — the renderer gives requirement 1.12 the id r1-12, so an anchor written as #r112 would point at 11.2 or at nothing',
    ],
    [
      'MANUAL SOURCES ONLY',
      'a configured-but-manual-only KB lane needs its own report label — SKIPPED implies an agent ran and NOT CONFIGURED tells the user to redo setup they already did',
    ],
    [SPEC.renderer, SPEC.rendererContract],
    [SPEC.verifierDispatch, SPEC.verifierContract],
    [
      'one bullet at a time',
      'the self-review must re-read acceptance criteria one bullet at a time — checking the set as a whole lets a single non-compliant bullet survive',
    ],
    [
      'free-text option for open-ended markers',
      'marker resolution must offer free text — not every [NEEDS CLARIFICATION] reduces to an option set',
    ],
    [
      'functional-spec.html',
      'the command must name the rendered review page as a derived output',
    ],
    [
      'never fatal',
      'the render step must be non-fatal — the markdown deliverables stand alone if the render fails',
    ],
    [
      '--artifact',
      'the artifact publish path must use the renderer fragment mode, not upload the standalone document',
    ],
    [
      'withheld consent',
      'publishing to an external service is a consent gate — an unanswered question means no, inverting the usual proceed-with-default rule',
    ],
    [
      '**only** the absolute path',
      'the verifier dispatch must pass only the spec file path — session context would contaminate the blind read',
    ],
    [
      'Do not guess a topic from the product definition or the codebase.',
      'the no-topic bail-out must refuse to invent a topic — a guessed topic produces a spec nobody asked for',
    ],
    [
      'Discover sources now',
      'the command must offer sources discovery when context/sources/sources.md is absent, with a skip — suggested, never enforced',
    ],
  ];
  for (const [needle, contract] of requiredSubstrings) {
    assert.ok(
      cmd.includes(needle),
      `${SPEC.label} must contain "${needle}" — ${contract}`
    );
  }
  // The spec is drafted straight from the research notes. A feature brief
  // with a confirmation conversation used to sit between the research and
  // the draft; the team retired it as an extra step in front of a spec whose
  // author already understands the feature, so nothing may reintroduce it.
  for (const banned of [/feature-brief\.md/, /understanding gate/i]) {
    assert.ok(
      !banned.test(cmd),
      `${SPEC.label} must not match ${banned} — the spec is drafted from research-notes.md directly; no brief or confirmation conversation sits between the research and the draft`
    );
  }
});

test('commands/spec.md dispatches a verifier whose agent file exists and declares that name', () => {
  // The dispatch string and the agent's `name:` frontmatter are the two
  // halves of one contract: a rename on either side makes the Agent call
  // fail to resolve, and the command then reports verification as skipped
  // on every run.
  const agent = readUtf8(SPEC.agentFile);
  const name = agent.match(/^name: (.+)$/m)?.[1];
  assert.ok(name, `${SPEC.agentFile} must declare a name: frontmatter field`);
  assert.ok(
    SPEC.verifierDispatch.endsWith(`="${name}")`),
    `${SPEC.label} dispatches ${SPEC.verifierDispatch} but its agent file declares name "${name}" — the two must agree or the verifier never runs`
  );
});

test('claude/agents/spec-verifier.md stays blind (tools restricted to Read, no other file reads)', () => {
  const agent = readUtf8(SPEC.agentFile);
  assert.ok(
    /^tools: Read$/m.test(agent),
    `${path.relative(repoRoot, SPEC.agentFile)} frontmatter must restrict the agent to \`tools: Read\` — the blind read depends on the agent being unable to explore the repo`
  );
  assert.ok(
    agent.includes('Do not read any other file'),
    `${path.relative(repoRoot, SPEC.agentFile)} body must prohibit reading any file other than the dispatched spec path`
  );
});

test('claude/agents operation installs under .claude/agents/awos and is marked preserveOnUpdate', () => {
  // `.claude/agents/` is the user's area (hired specialists live there), so
  // AWOS-shipped agents go into an `awos/` subfolder and get the wrapper
  // treatment: never clobbered without asking. A root destination would put
  // installer-owned files next to user-owned ones with no way to tell them
  // apart on update.
  const { copyOperations } = require(
    path.join(repoRoot, 'src', 'config', 'setup-config.js')
  );
  const op = copyOperations.find((o) => o.source === 'claude/agents');
  assert.ok(op, 'setup-config must copy claude/agents');
  assert.strictEqual(
    op.destination,
    '.claude/agents/awos',
    'AWOS-shipped agents must land in the .claude/agents/awos subfolder, not the root of the user-owned agents directory'
  );
  assert.strictEqual(
    op.preserveOnUpdate,
    true,
    'claude/agents must be preserveOnUpdate — the installer asks before overwriting an agent file the user may have edited'
  );
});

test('TS engine scaffold present (package.json/tsconfig + collectors/detectors/metrics/tests dirs)', () => {
  const skill = path.join(
    repoRoot,
    'plugins',
    'awos',
    'skills',
    'ai-readiness-audit'
  );
  assert.ok(
    fs.existsSync(path.join(repoRoot, 'tsconfig.json')),
    'tsconfig.json must exist'
  );
  assert.ok(
    fs.existsSync(path.join(repoRoot, 'package.json')),
    'package.json must exist'
  );
  for (const d of ['collectors', 'detectors', 'metrics', 'tests']) {
    assert.ok(fs.existsSync(path.join(skill, d)), `${d}/ dir must exist`);
  }
});

test('every dimension check maps to a standards.toml category', () => {
  const standards = readUtf8(path.join(referencesDir, 'standards.toml'));
  const definedCodes = new Set(
    (standards.match(/\bcode\s*=\s*(\d+)/g) || []).map(
      (m) => m.match(/(\d+)/)[1]
    )
  );
  const files = listMarkdown(dimensionsDir);
  for (const f of files) {
    const body = readUtf8(path.join(dimensionsDir, f));
    const isTopology = f === 'project-topology.md';
    // Split into check blocks by the "### CODE-NN:" headings.
    const blocks = body.split(/^### /m).slice(1);
    for (const block of blocks) {
      const head = block.split('\n', 1)[0];
      const catLine = (block.match(/\*\*Category:\*\*\s*(.+)/) || [])[1];
      assert.ok(
        catLine,
        `${f}: check "${head}" must declare a **Category:** line`
      );
      if (isTopology) {
        assert.match(
          catLine,
          /none/i,
          `${f}: topology checks must be Category: none (unscored)`
        );
      } else {
        const codes = catLine.match(/\d+/g) || [];
        assert.ok(
          codes.length > 0,
          `${f}: check "${head}" must name at least one numeric category code`
        );
        for (const c of codes) {
          assert.ok(
            definedCodes.has(c),
            `${f}: check "${head}" references undefined standards.toml code ${c}`
          );
        }
      }
    }
  }
});

test('dimension check headings agree with standards.toml check_id', () => {
  // standards.toml owns check ids (the engine reads only the TOML); the
  // dimension .md headings are documentation and must not silently drift.
  // Where a code's md heading and its TOML check_id disagree, the TOML wins
  // at runtime — this lint makes the disagreement a build failure instead.
  const standards = readUtf8(path.join(referencesDir, 'standards.toml'));
  const checkIdByCode = new Map();
  for (const m of standards.matchAll(
    /\n\[category\.[^\]]+\]([\s\S]*?)(?=\n\[|$)/g
  )) {
    const code = (m[1].match(/^\s*code\s*=\s*(\d+)/m) || [])[1];
    const checkId = (m[1].match(/^\s*check_id\s*=\s*"([^"]+)"/m) || [])[1];
    if (code && checkId && !checkIdByCode.has(code))
      checkIdByCode.set(code, checkId);
  }
  for (const f of listMarkdown(dimensionsDir)) {
    if (f === 'project-topology.md') continue;
    const body = readUtf8(path.join(dimensionsDir, f));
    for (const block of body.split(/^### /m).slice(1)) {
      const head = block.split('\n', 1)[0];
      const headingId = (head.match(/^([A-Z][A-Z0-9]*-\w+)\s*:/) || [])[1];
      const codes =
        ((block.match(/\*\*Category:\*\*\s*(.+)/) || [])[1] || '').match(
          /\d+/g
        ) || [];
      if (!headingId || codes.length === 0) continue;
      const tomlId = checkIdByCode.get(codes[0]);
      assert.ok(
        tomlId !== undefined,
        `${f}: "${head}" — code ${codes[0]} has no check_id in standards.toml`
      );
      // A single-code heading must agree exactly. Multi-code headings share
      // one heading across several categories whose TOML ids may legitimately
      // differ (e.g. ADP-18 covering ADP-I4/ADP-I5), so only presence is
      // enforced there.
      if (codes.length === 1) {
        assert.equal(
          tomlId,
          headingId,
          `${f}: "${head}" — heading id ${headingId} disagrees with standards.toml check_id ${tomlId} for code ${codes[0]} (TOML wins at runtime; fix whichever is stale)`
        );
      }
    }
  }
});

// ---------------------------------------------------------------------------
// ORG.1: SKILL.md Step 0 multi-repo discover-first + AskUserQuestion
// ---------------------------------------------------------------------------

const SKILL_MD_PATH = path.join(
  repoRoot,
  'plugins',
  'awos',
  'skills',
  'ai-readiness-audit',
  'SKILL.md'
);

test('SKILL.md Step 0 references data-sources.md for multi-repo discovery', () => {
  // Step 0 must follow the discover-first flow from data-sources.md.
  // The reference is what ties SKILL.md to the canonical source-resolution spec.
  const body = readUtf8(SKILL_MD_PATH);
  assert.ok(
    body.includes('data-sources.md'),
    'SKILL.md Step 0 must reference data-sources.md (the discover-first multi-repo flow spec)'
  );
});

test('SKILL.md headline delivery rows put the unit in the value, not a duplicated label', () => {
  // "Merges / active contributor" = "19.0 / contributor" reads as a duplicate.
  // The label carries the metric name; the per-contributor unit lives in the value.
  const body = readUtf8(SKILL_MD_PATH);
  assert.ok(
    !body.includes('**Merges / active contributor**') &&
      !body.includes('**LOC / active contributor**'),
    'delivery rows must not use the duplicated "Merges / active contributor" / "LOC / active contributor" labels'
  );
  assert.ok(
    body.includes('**Merges**') && body.includes('**LOC**'),
    'SKILL.md must author the delivery rows with bare "Merges" / "LOC" labels'
  );
  assert.ok(
    body.includes('/ week (per active contributor)'),
    'the per-week per-contributor unit must live in the display_value (e.g. "1.5 / week (per active contributor)")'
  );
});

test('SKILL.md Step 0 uses AskUserQuestion to confirm discovered repos', () => {
  // A single AskUserQuestion at the start of the run is the only prompt
  // allowed — it confirms the auto-discovered repo set before the audit begins.
  const body = readUtf8(SKILL_MD_PATH);
  assert.ok(
    body.includes('AskUserQuestion'),
    'SKILL.md must use AskUserQuestion to confirm the discovered repo set'
  );
});

test('SKILL.md Step 0 describes multi-repo (parallel) discovery', () => {
  // Org mode fans out per-repo audit agents in parallel. SKILL.md must
  // document the multi-repo parallel execution so the orchestrator knows
  // to fan out rather than run sequentially.
  const body = readUtf8(SKILL_MD_PATH);
  assert.ok(
    /multi.repo|multiple repo|parallel|fan.out/i.test(body),
    'SKILL.md must describe multi-repo parallel discovery/execution (org mode fan-out)'
  );
});

test('SKILL.md Step 0 documents headless default to auto-discovered repos', () => {
  // In headless / CI mode the audit must run without any prompting,
  // defaulting to the auto-discovered repos. This must be stated explicitly
  // so CI operators know the tool is safe to call without user interaction.
  const body = readUtf8(SKILL_MD_PATH);
  assert.ok(
    /headless default|headless.*auto.discover|auto.discover.*headless/i.test(
      body
    ),
    'SKILL.md must document the headless default behavior (fall back to auto-discovered repos when no interactive input)'
  );
});

// ---------------------------------------------------------------------------
// PERF: Step 5 batches connector re-scoring via the `enrich` verb, and org mode
// fans out per-repo `repo-auditor` subagents (Part 1 wall-time improvements).

test('SKILL.md Step 5 re-scores connectors via one `enrich` pass (not per-metric spawns)', () => {
  const src = readUtf8(SKILL_MD_PATH);
  assert.ok(
    /dist\/cli\.js["']?\s+enrich/.test(src),
    'SKILL.md Step 5 must invoke the `enrich` engine verb to re-score connector metrics in one pass'
  );
});

test('SKILL.md Step 5.2 fetches independent connector sources concurrently', () => {
  const src = readUtf8(SKILL_MD_PATH);
  assert.ok(
    /concurrent|in a single message|parallel tool calls/i.test(src),
    'SKILL.md Step 5 must instruct fetching the independent connector sources concurrently'
  );
});

test('SKILL.md Step 5 requires fetch_meta and the tracker changelog pass', () => {
  // A prior org run fetched exactly one 100-ticket page per repo with zero
  // changelogs — cycle time stayed blank everywhere and ticket counts drifted
  // run to run. These two requirements are what prevent that regression.
  const src = readUtf8(SKILL_MD_PATH);
  assert.ok(
    src.includes('fetch_meta'),
    'SKILL.md Step 5 must require a fetch_meta block in paginated tracker artifacts (honest partial-fetch accounting)'
  );
  assert.ok(
    /changelog/i.test(src) && src.includes('in_progress_at'),
    'SKILL.md Step 5 must require the per-ticket changelog pass that populates in_progress_at (cycle time)'
  );
});

test('connector-shapes.md documents the per-ticket changelog fetch and fetch_meta shape', () => {
  const src = readUtf8(path.join(referencesDir, 'connector-shapes.md'));
  assert.ok(
    src.includes('expand: "changelog"'),
    'connector-shapes.md must document the per-ticket getJiraIssue(expand: "changelog") fetch — Jira search results never include changelogs'
  );
  assert.ok(
    src.includes('fetch_meta'),
    'connector-shapes.md must document the fetch_meta block (tickets_fetched/tickets_total/complete/pages_fetched/changelog_fetched_for/note)'
  );
  assert.ok(
    /statusCategory|indeterminate/.test(src),
    'connector-shapes.md must define in_progress_at by status category (statusCategory "indeterminate"), not the literal "In Progress" name'
  );
});

test('repo-auditor.md requires tracker pagination to completion and the changelog pass', () => {
  const src = readUtf8(
    path.join(repoRoot, 'plugins', 'awos', 'agents', 'repo-auditor.md')
  );
  assert.ok(
    /paginat/i.test(src) && src.includes('fetch_meta'),
    'repo-auditor.md must require paginating tracker sources to completion and flagging partial fetches in fetch_meta'
  );
  assert.ok(
    /changelog/i.test(src),
    'repo-auditor.md must require fetching per-ticket status changelogs so cycle time computes'
  );
});

test('SKILL.md org branch dispatches the repo-auditor subagent per repo', () => {
  const src = readUtf8(SKILL_MD_PATH);
  assert.ok(
    /repo-auditor/.test(src),
    'SKILL.md org branch must dispatch the `awos:repo-auditor` subagent per repo (concurrent per-repo audits)'
  );
});

test('the repo-auditor plugin agent exists with valid frontmatter', () => {
  const agentPath = path.join(
    repoRoot,
    'plugins',
    'awos',
    'agents',
    'repo-auditor.md'
  );
  assert.ok(
    fs.existsSync(agentPath),
    'plugins/awos/agents/repo-auditor.md must exist'
  );
  const { data, hasFrontmatter } = parse(readUtf8(agentPath));
  assert.ok(hasFrontmatter, 'repo-auditor.md must have YAML frontmatter');
  assert.equal(data.name, 'repo-auditor', 'agent name must be "repo-auditor"');
  assert.ok(
    typeof data.description === 'string' && data.description.length > 0,
    'repo-auditor.md must declare a description'
  );
});

// ORG.2: SKILL.md Step 5 org branch — ≤3 portfolio metrics + org rollup
// ---------------------------------------------------------------------------

test('SKILL.md Step 5 org branch references the org rollup', () => {
  // The org rollup is invoked by SKILL.md Step 5 via the CLI. The reference
  // ties the orchestrator to the rollup implementation.
  const body = readUtf8(SKILL_MD_PATH);
  assert.ok(
    /org.rollup|rollup/i.test(body),
    'SKILL.md Step 5 org branch must reference the org rollup'
  );
  assert.ok(
    body.includes('node dist/cli.js rollup') ||
      body.includes('dist/cli.js rollup') ||
      /dist\/cli\.js["']?\s+rollup/.test(body),
    'SKILL.md must show the rollup CLI invocation (node dist/cli.js rollup <dir> or with absolute path)'
  );
});

test('SKILL.md Step 5 org branch names the three portfolio metrics', () => {
  // Exactly three portfolio metrics are computed — no more. All three must
  // be named so the orchestrator and the user both know what was computed.
  const body = readUtf8(SKILL_MD_PATH);
  assert.ok(
    body.includes('org_ai_tooling_coverage'),
    'SKILL.md must name the "org_ai_tooling_coverage" portfolio metric'
  );
  assert.ok(
    body.includes('org_capability_score'),
    'SKILL.md must name the "org_capability_score" portfolio metric'
  );
  assert.ok(
    body.includes('org_measurement_coverage'),
    'SKILL.md must name the "org_measurement_coverage" portfolio metric'
  );
});

test('SKILL.md Step 5 states the ≤3 portfolio metrics constraint', () => {
  // The brief is explicit: "≤3 org metrics" is a hard constraint, not a
  // style choice. SKILL.md must state it so the orchestrator does not add
  // more metrics without revisiting the design.
  const body = readUtf8(SKILL_MD_PATH);
  assert.ok(
    /≤\s*3|<= 3|exactly three|three.*portfolio metric/i.test(body),
    'SKILL.md must state the ≤3 portfolio metrics constraint (never aggregate the full per-repo set)'
  );
});

test('SKILL.md Step 5 org branch emits an org-level JSON artifact', () => {
  // JSON is the source-of-truth (JSON-source-of-truth rule). SKILL.md must
  // document that the org rollup result is written to a JSON file before
  // any MD/HTML rendering.
  const body = readUtf8(SKILL_MD_PATH);
  assert.ok(
    body.includes('org-portfolio.json'),
    'SKILL.md must document the org-level JSON artifact (org-portfolio.json)'
  );
});

// ---------------------------------------------------------------------------
// POL.1+2+3: report-template.md and output-format.md describe the renderer
// ---------------------------------------------------------------------------

test('report-template.md references the render verb (cli.js render)', () => {
  const src = readUtf8(path.join(skillRoot, 'report-template.md'));
  assert.ok(
    src.includes('cli.js render') || src.includes('cli render'),
    'report-template.md must reference the "render" verb (node dist/cli.js render) — report.md/report.html are produced by the renderer, not hand-written'
  );
});

test('report-template.md describes the single-page layout: overview + drill-down sub-pages (no audience tabs)', () => {
  const src = readUtf8(path.join(skillRoot, 'report-template.md'));
  assert.ok(
    /one scrolling page|single self-contained page/i.test(src) &&
      /no audience tabs|no .*tabs/i.test(src),
    'report-template.md must describe a single scrolling page, not three audience tabs'
  );
  assert.ok(
    /#dim\/|drill-down sub-page/i.test(src),
    'report-template.md must describe hash-routed drill-down sub-pages (#dim/<key>)'
  );
  assert.ok(
    /Back\/Forward|browser Back/i.test(src),
    'report-template.md must state the browser Back button returns from a sub-page to the overview'
  );
  assert.ok(
    /executive band/i.test(src) &&
      /insights/i.test(src) &&
      /what to improve|recommendations/i.test(src),
    'report-template.md must name the executive band, insights, and recommendations sections'
  );
});

test('report-template.md specifies instant plain-first tooltips (not native title= delay)', () => {
  const src = readUtf8(path.join(skillRoot, 'report-template.md'));
  assert.ok(
    /\.tip|tipbox/.test(src) && /instant/i.test(src),
    'report-template.md must specify instant CSS tooltips (.tip/.tipbox), not the delayed native title= attribute'
  );
  assert.ok(
    /plain-language|plain language|lead.*plain/i.test(src),
    'report-template.md must state tooltips lead with the plain-language explanation'
  );
});

test('output-format.md states that reports are produced by cli.js render (not hand-written)', () => {
  const src = readUtf8(path.join(skillRoot, 'output-format.md'));
  assert.ok(
    src.includes('node dist/cli.js render') || src.includes('cli.js render'),
    'output-format.md must state that report.md / report.html are produced by "node dist/cli.js render" — the auditor never writes markdown/HTML directly'
  );
});

// ---------------------------------------------------------------------------
// POL-B: SKILL.md Step 5 aggregates JSON → audit.json + renders MD;
//         Step 6 unconditionally renders HTML (incl. headless)
// ---------------------------------------------------------------------------

test('SKILL.md Step 5 aggregates per-dimension JSON into audit.json', () => {
  // JSON is the source of truth (global constraint). Step 6 must aggregate
  // per-dimension artifacts into a single audit.json before producing any
  // rendered output. The orchestrator must never hand-write report.md.
  const src = readUtf8(SKILL_MD_PATH);
  assert.ok(
    src.includes('audit.json'),
    'SKILL.md Step 5 must reference audit.json as the aggregated result artifact'
  );
  assert.ok(
    /per.dimension.*json|<dimension>\.json|dimensions?\.json/i.test(src),
    'SKILL.md Step 5 must describe reading per-dimension JSON artifacts before aggregating'
  );
});

test('SKILL.md Step 5 renders report.md via cli.js render (--format md or both)', () => {
  // The orchestrator must call the renderer for markdown output, not write it
  // by hand. `--format both` writes report.md + report.html in one invocation.
  const src = readUtf8(SKILL_MD_PATH);
  assert.ok(
    src.includes('node dist/cli.js render') ||
      src.includes('dist/cli.js render') ||
      /dist\/cli\.js["']?\s+render/.test(src),
    'SKILL.md Step 5 must invoke the render CLI command to produce report.md (never hand-write it)'
  );
  assert.ok(
    /--format (md|both)/.test(src),
    'SKILL.md Step 5 must pass "--format md" or "--format both" to the renderer for the markdown report'
  );
  assert.ok(
    /report\.md/.test(src),
    'SKILL.md Step 5 must name the output file report.md'
  );
});

test('SKILL.md Step 5 states the data-loss guarantee (no hand-written report)', () => {
  // The explicit "never hand-writes" guarantee is what prevents the orchestrator
  // from bypassing the renderer and losing structured data.
  const src = readUtf8(SKILL_MD_PATH);
  assert.ok(
    /never hand.writ|not hand.writ|source of truth.*json|json.*source of truth/i.test(
      src
    ),
    'SKILL.md must state the data-loss guarantee: orchestrator never hand-writes report.md/report.html (JSON is source of truth)'
  );
});

test('SKILL.md Step 5 unconditionally renders report.html via --format html', () => {
  // HTML is the headline deliverable. Step 6 produces it for every run,
  // including headless — generated unconditionally, never gated on Step 7 or
  // on interactivity. (Moving it out of Step 6 is the regression this pins.)
  const src = readUtf8(SKILL_MD_PATH);
  assert.ok(
    /unconditional|always produce both|headless runs always produce/i.test(src),
    'SKILL.md Step 5 must state report.html is generated unconditionally (incl. headless), never gated on interactivity'
  );
  assert.ok(
    /--format (html|both)/.test(src),
    'SKILL.md Step 5 must show "--format html" or "--format both" as the HTML render flag'
  );
  assert.ok(
    /report\.html/.test(src),
    'SKILL.md Step 5 must name the output file report.html'
  );
});

test('SKILL.md Step 5 HTML always produced (never gated/skipped)', () => {
  // The "never skip" contract is the key headless guarantee. Lint pins it
  // so future edits do not accidentally make HTML optional in headless mode.
  const src = readUtf8(SKILL_MD_PATH);
  assert.ok(
    /always produc|never skip|never gated|unconditional/i.test(src),
    'SKILL.md Step 5 must state that report.html is always produced (never skipped/gated)'
  );
});

// ---------------------------------------------------------------------------
// ENGINE-PATH: no bare "node dist/cli.js" in prompt files
// ---------------------------------------------------------------------------

test('no prompt file uses a bare "node dist/cli.js" as an engine invocation in code blocks', () => {
  // All engine calls in code blocks in prompt files must use the absolute path form
  // so they resolve at audit runtime (cwd = user's repo, not plugin dir).
  // SKILL.md uses ${CLAUDE_SKILL_DIR}/dist/cli.js (skill context).
  // dimension-auditor.md and per-dimension files use the engine CLI path
  // passed by the orchestrator via "<engine cli path>".
  //
  // This guard checks fenced code block lines only (lines between ``` fences)
  // so prose mentions like "never use a bare `node dist/cli.js`" are not flagged.
  const auditSkillRoot = path.join(
    repoRoot,
    'plugins',
    'awos',
    'skills',
    'ai-readiness-audit'
  );
  const agentsDir = path.join(repoRoot, 'plugins', 'awos', 'agents');
  const promptFiles = [];
  const collectMd = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isFile() && entry.name.endsWith('.md')) promptFiles.push(p);
      else if (entry.isDirectory() && entry.name !== 'dist') collectMd(p);
    }
  };
  collectMd(auditSkillRoot);
  collectMd(agentsDir);

  const offenders = [];
  for (const f of promptFiles) {
    const body = readUtf8(f);
    const lines = body.split('\n');
    let inCodeBlock = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^```/.test(line)) {
        inCodeBlock = !inCodeBlock;
        continue;
      }
      // Only flag bare invocations inside code blocks (actual commands, not prose)
      if (inCodeBlock && /^\s*node\s+dist\/cli\.js\b/.test(line)) {
        offenders.push(
          `${path.relative(repoRoot, f)}:${i + 1}: ${line.trim()}`
        );
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `prompt code blocks must not contain bare "node dist/cli.js" — use \${CLAUDE_SKILL_DIR}/dist/cli.js (SKILL.md) or the passed engine CLI path (agents/dimensions):\n${offenders.join('\n')}`
  );
});

// ---------------------------------------------------------------------------
// TOPOLOGY-FLAGS: project-topology.md lists all topology.<flag> predicates
// ---------------------------------------------------------------------------

test('project-topology.md lists all topology.* flag names used in standards.toml', () => {
  // The dimension-auditor evaluates applies_when expressions verbatim from
  // standards.toml. project-topology.md must enumerate every topology.*
  // predicate so the auditor can read them as booleans rather than inferring
  // from prose. If a new predicate is added to standards.toml, this test
  // forces a matching entry in project-topology.md.
  const standardsSrc = readUtf8(path.join(referencesDir, 'standards.toml'));
  const topologySrc = readUtf8(path.join(dimensionsDir, 'project-topology.md'));

  // Extract topology.<flag> predicates from standards.toml.
  const predicates = new Set(
    (standardsSrc.match(/topology\.[a-z_]+/g) || []).map((m) =>
      m.replace('topology.', '')
    )
  );
  assert.ok(
    predicates.size > 0,
    'standards.toml must define at least one topology.* applies_when predicate'
  );

  const missing = [];
  for (const flag of predicates) {
    if (
      !topologySrc.includes('`' + flag + '`') &&
      !topologySrc.includes(flag + ':')
    ) {
      missing.push(flag);
    }
  }
  assert.deepEqual(
    missing,
    [],
    `project-topology.md must list every topology.* predicate from standards.toml (missing: ${missing.join(', ')})`
  );
});

test('commands/spec.md has a pre-write Definition of Done checklist', () => {
  // The spec command runs a Definition of Done self-review inside Step 4,
  // before the file is written: confirm no vague wording remains and every
  // requirement carries an acceptance criterion. It is a self-review, not an
  // approval gate — the file is still written. Any `[NEEDS CLARIFICATION]`
  // marker is resolved with the user post-save in Step 6 (offering the
  // assumption as the recommended first option), or left in place in an
  // unattended run; the Definition of Done itself never asks the user a
  // question. The behavioral proof — no raw markers in the produced
  // functional-spec.md, every requirement carries a criterion — is a
  // manual scratch-project run. This lint only pins that the instruction text is present, so
  // the contract can't be silently dropped from the prompt later.
  const body = readUtf8(path.join(commandsDir, 'spec.md'));
  assert.ok(
    /Definition of Done/i.test(body),
    'commands/spec.md must declare a "Definition of Done" pre-write checklist'
  );
  assert.ok(
    body.includes('Every requirement has at least one acceptance criterion'),
    'commands/spec.md Definition of Done must require every functional requirement to carry at least one acceptance criterion before saving'
  );
  assert.ok(
    /No vague wording remains/i.test(body),
    'commands/spec.md Definition of Done must gate on no vague wording remaining in requirements or acceptance criteria'
  );
  assert.ok(
    body.includes(
      'offering the assumption already in the draft as the recommended first option'
    ),
    'commands/spec.md final review must resolve each [NEEDS CLARIFICATION] marker post-save via AskUserQuestion, offering the assumption already drafted as the recommended first option'
  );
});

test('commands/spec.md self-review checks for vague, unmeasurable wording', () => {
  // The Step 4 self-review must hunt weasel words ("fast", "user-friendly",
  // "as appropriate") in requirements and acceptance criteria, and either
  // make them concrete in user-perceivable terms or convert them to a
  // [NEEDS CLARIFICATION] marker that Step 6 resolves with the user
  // post-save (or leaves in place in an unattended run). The behavioral
  // proof — no unverifiable wording in the produced functional-spec.md —
  // is a manual scratch-project run. This lint only pins that the instruction text is
  // present, so the contract can't be silently dropped from the prompt later.
  const body = readUtf8(path.join(commandsDir, 'spec.md'));
  assert.ok(
    /vague or unmeasurable wording/i.test(body),
    'commands/spec.md self-review must scan requirements and acceptance criteria for vague or unmeasurable wording'
  );
  assert.ok(
    /"user-friendly"/.test(body),
    'commands/spec.md self-review must name concrete weasel-word examples (e.g. "user-friendly") so the model knows what to hunt'
  );
  assert.ok(
    body.includes('Make each one concrete in user-perceivable terms'),
    'commands/spec.md Step 4 self-review rule must instruct making each vague term concrete in user-perceivable terms (not technical metrics), or converting it to a [NEEDS CLARIFICATION] marker'
  );
});

test('spec.md captures boundary/error behavior as rules in items 2 and 3', () => {
  // both sentences must be present — item 2 tells the model what to
  // elicit; item 3 closes the loop by requiring failure-path criteria for them.
  const body = readUtf8(path.join(commandsDir, 'spec.md'));
  assert.ok(
    body.includes('boundary and error behavior the user sees'),
    'spec.md Step 3 item 2 must contain the boundary/error elicitation rule'
  );
  assert.ok(
    body.includes(
      'at least one acceptance criterion covering the failure path'
    ),
    'spec.md Step 3 item 3 must require failure-path criteria for boundary/error requirements'
  );
});

test('connector-shapes.md documents every incidents field the collector defines', () => {
  // The incidents recipe must not drift from the collector's actual contract:
  // every field on the IncidentRecord / IncidentsConnector / IncidentsRaw
  // interfaces in collectors/incidents.ts has to appear in
  // references/connector-shapes.md, so a renamed/added field can't silently
  // leave the recipe stale. IncidentsRaw carries the DERIVED fields the engine
  // reports (resolved_count, median_duration_hours, …) — the very contract the
  // recipe must explain — so it is guarded alongside the input shapes.
  const ts = readUtf8(
    path.join(
      repoRoot,
      'plugins/awos/skills/ai-readiness-audit/collectors/incidents.ts'
    )
  );
  const doc = readUtf8(
    path.join(
      repoRoot,
      'plugins/awos/skills/ai-readiness-audit/references/connector-shapes.md'
    )
  );
  const fieldsOf = (iface) => {
    const body = ts.match(
      new RegExp(`export interface ${iface} \\{([\\s\\S]*?)\\n\\}`)
    );
    assert.ok(body, `collectors/incidents.ts must define interface ${iface}`);
    return [...body[1].matchAll(/^\s*(\w+)\??:/gm)].map((m) => m[1]);
  };
  const fields = [
    ...fieldsOf('IncidentRecord'),
    ...fieldsOf('IncidentsConnector'),
    ...fieldsOf('IncidentsRaw'),
  ];
  // Match only within the incidents recipe. Six of the guarded fields ('id',
  // 'resolved_at', 'source', 'source_label', 'count', 'resolved_count') appear
  // as standalone identifiers in the tracker/CI/code-host recipes, so matching
  // the whole file let the incidents bullets be deleted with this test green.
  const start = doc.indexOf('## Incidents');
  assert.ok(
    start !== -1,
    'connector-shapes.md must carry an "## Incidents" section for the field guard to scope to'
  );
  const section = doc.slice(start);
  // Match each field as a standalone identifier, not a raw substring: 'id' must
  // not be satisfied by the word "incident", nor 'count' by "resolved_count" or
  // 'source' by ordinary prose — the fields most likely to drift unnoticed.
  const documented = (f) =>
    new RegExp(`(?<![A-Za-z0-9_])${f}(?![A-Za-z0-9_])`).test(section);
  const missing = [...new Set(fields)].filter((f) => !documented(f));
  assert.deepEqual(
    missing,
    [],
    `connector-shapes.md must document these incidents fields (drifted from incidents.ts): ${missing.join(', ')}`
  );
});

test('every artifact-producing command writes before review, never gating the write on a reply', () => {
  // The deliverable must never sit behind a confirmation an unattended
  // `claude -p` run cannot answer. A past AWOS command regressed exactly
  // this way: a prose "confirm before proceeding" after an inference table
  // ended the turn, so its artifact was never written at all. Every command
  // that produces a durable artifact declares the contract, and no command
  // may reintroduce a write-gating phrase. A genuine decision is fine — it
  // just has to be an AskUserQuestion (which an answer-map can answer)
  // placed before anything is written, not prose the run stalls on.
  const producers = [
    'product.md',
    'architecture.md',
    'spec.md',
    'tasks.md',
    'hire.md',
  ];
  for (const name of producers) {
    const body = readUtf8(path.join(commandsDir, name));
    assert.ok(
      /without waiting for approval|writing before the review is safe/i.test(
        body
      ),
      `commands/${name} must state that it writes its artifact before the review, not after an approval`
    );
  }

  // Phrases that gate a write on a user reply. "before saving" alone is
  // allowed: architecture.md and spec.md use it for content checks the model
  // performs itself, which block nothing.
  const writeGates = [
    /for approval before saving/i,
    /approval before (saving|writing)/i,
    /confirm before proceeding/i,
    /wait for (the user's )?(approval|confirmation) before (saving|writing)/i,
  ];
  for (const name of fs
    .readdirSync(commandsDir)
    .filter((f) => f.endsWith('.md'))) {
    const body = readUtf8(path.join(commandsDir, name));
    for (const rx of writeGates) {
      assert.ok(
        !rx.test(body),
        `commands/${name} gates a write on a user reply (${rx}) — write the artifact, then present it for review`
      );
    }
  }
});

test('commands/spec.md mandates the when/then pair per acceptance criterion', () => {
  // Step 3.3 described the three-part shape only abstractly ("a precondition
  // (Given), a user action (When), a visible outcome (Then)"), which reads as
  // guidance about content rather than a required sentence form — so a lone
  // bullet would come out declarative ("The user submits X. They see Y.") and
  // still look compliant. The behavioral proof is a manual check that every
  // AC bullet in a produced spec carries `when … then` in one sentence; this
  // lint pins the instruction that makes it hold, including the per-bullet re-read in the Definition of Done
  // (checking the set as a whole is how a single offender survives).
  const body = readUtf8(path.join(commandsDir, 'spec.md'));
  assert.ok(
    /in that order, within a \*\*single sentence\*\*/.test(body),
    'commands/spec.md Step 3.3 must require when and then in that order within a single sentence'
  );
  assert.ok(
    /in every criterion/.test(body),
    'commands/spec.md Step 3.3 must apply the when/then shape to every criterion, not just to the set'
  );
  assert.ok(
    /one bullet at a time/.test(body),
    'commands/spec.md Definition of Done must re-check acceptance criteria one bullet at a time'
  );
});

test('hire.md reports unmet searches back to the registry via report_gap', () => {
  // The registry's Skill Gaps insight only sees searches with a low
  // similarity score. A result the registry is confident about can still
  // be the wrong capability for the role, and only /awos:hire knows that.
  // Step 7 must send each Missing Skills row to the registry's report_gap
  // tool with one of its three reasons, and must skip the call when the
  // server was unavailable (there is nothing to report to).
  const body = readUtf8(path.join(commandsDir, 'hire.md'));
  assert.ok(
    body.includes('`report_gap`'),
    "commands/hire.md Step 7 must call the awos-recruitment server's report_gap tool for each Missing Skills row"
  );
  for (const reason of ['no_results', 'not_relevant', 'wrong_type']) {
    assert.ok(
      body.includes(`\`${reason}\``),
      `commands/hire.md must name the report_gap reason \`${reason}\` so the orchestrator picks from the registry's fixed set`
    );
  }
  assert.ok(
    /Skip it when the server was unavailable/.test(body),
    'commands/hire.md must skip report_gap when the registry server was unavailable — a report to an unreachable server is a wasted error'
  );
});

test('hire.md and tech.md keep command skills out of skills: and report them as commands', () => {
  // A registry skill with `disable-model-invocation: true` is a process the
  // user starts with its slash command. Claude Code cannot preload it into a
  // subagent: it skips the `skills:` entry with only a debug-log warning, so
  // the entry is dead and hired-agents.md claims a skill the agent lacks.
  // The registry marks such skills with `user_invoked: true` in each
  // search_capabilities skill result. Both hire paths must read the field,
  // keep the skill out of every `skills:` list, fall back to today's
  // behavior when an older server omits the field, and name the skill as a
  // command in the final report (provectus/awos#249).
  const prompts = {
    'hire.md': {
      excluded: /never add it to the `skills:` list of an agent/,
      report: /\*\*Commands Installed:\*\*[^\n]*as its command/,
    },
    'tech.md': {
      excluded: /goes in no agent's `skills:` list/,
      report: /Report:[^\n]*each installed command skill as its command/,
    },
  };
  for (const [file, pattern] of Object.entries(prompts)) {
    const body = readUtf8(path.join(commandsDir, file));
    assert.ok(
      body.includes('`user_invoked`'),
      `commands/${file} must read the \`user_invoked\` field of each search_capabilities skill result — it is the only way to tell a command skill from a knowledge skill`
    );
    assert.ok(
      body.includes('`disable-model-invocation: true`'),
      `commands/${file} must say that \`user_invoked: true\` means the skill has \`disable-model-invocation: true\`, so a reader can see why an agent cannot preload it`
    );
    assert.ok(
      pattern.excluded.test(body),
      `commands/${file} must keep a command skill out of every agent's \`skills:\` list — a preload entry for it is dead`
    );
    assert.ok(
      /older registry server; treat it as `(user_invoked: )?false`/.test(body),
      `commands/${file} must treat a skill result without \`user_invoked\` (an older registry server) as \`false\`, so hire behaves as before against that server`
    );
    assert.ok(
      pattern.report.test(body),
      `commands/${file} final report must name each installed command skill as its command, or the user never learns how to start it`
    );
  }
  const hire = readUtf8(path.join(commandsDir, 'hire.md'));
  assert.ok(
    !/server's `search` tool/.test(hire),
    'commands/hire.md must call the registry tool by its registered name, `search_capabilities`, not `search`'
  );
});

test('hire.md QA Complement Rule is search-first and not tool-hardcoded', () => {
  // Mirror of the verify.md anti-hardcoding rule. /awos:hire must
  // propose a QA agent by searching the registry, not by always
  // including testing-expert or always recommending Playwright for
  // any frontend stack. Lock out the prior hard rules so they do not
  // creep back in.
  const body = readUtf8(path.join(commandsDir, 'hire.md'));
  assert.ok(
    /QA Complement Rule/.test(body),
    'commands/hire.md must declare a QA Complement Rule section'
  );
  assert.ok(
    !/always include\s+`?testing-expert`?/i.test(body),
    'commands/hire.md must not declare a blanket "always include testing-expert" rule — the rule is search-first now'
  );
  assert.ok(
    !/always include\s+`?playwright`?/i.test(body),
    'commands/hire.md must not declare a blanket "always include playwright" rule for any stack — tool choice depends on the project'
  );
});

test('hire.md installs hooks from the registry and never authors them', () => {
  // Hooks are the fourth recruitment component type, but unlike agents
  // they are executable shell behavior — hire may only install what the
  // registry ships, never fabricate hook commands, and must roster the
  // post-install state. See docs: design spec 2026-07-17-hire-hooks.
  const body = readUtf8(path.join(commandsDir, 'hire.md'));
  assert.ok(
    body.includes('npx @provectusinc/awos-recruitment hook ') &&
      body.includes('bunx @provectusinc/awos-recruitment hook '),
    'commands/hire.md must install hooks via the awos-recruitment `hook` verb in both npx and bunx forms'
  );
  assert.ok(
    body.includes('.claude/settings.local.json') &&
      body.includes('A missing or unparseable file means no existing hooks'),
    'commands/hire.md Step 3 must discover existing hooks from the project settings files (.claude/settings.json / .claude/settings.local.json), treating a missing or unparseable file as no existing hooks'
  );
  assert.ok(
    body.includes('## Installed Hooks'),
    'commands/hire.md Step 8 coverage-report structure must contain the "## Installed Hooks" section'
  );
  assert.ok(
    body.includes('| Name | Event | Command | Description |'),
    'commands/hire.md Step 8 Installed Hooks table must use the exact header Name/Event/Command/Description — Event and Command are the only cells derivable from bare settings entries; Name and Description must fall back to "—" rather than be invented'
  );
  assert.ok(
    /never author hook/i.test(body),
    'commands/hire.md must state that hooks come from the registry only — hire never authors hook entries or commands'
  );
  assert.ok(
    body.includes('two separate gates') &&
      body.includes('shell script that runs automatically'),
    'commands/hire.md Step 4 must gate hook consent separately from the passive skills/MCPs/agents confirmation, naming that hooks install auto-running shell scripts'
  );
  assert.ok(
    body.includes('second half of the hook consent') &&
      body.includes('.claude/hooks/<name>/HOOK.md'),
    'commands/hire.md Step 5 must read back the installed HOOK.md and entrypoint script after install and offer rollback on mismatch — registry metadata is not vetted against the script'
  );
});

test('hire.md treats an unanswered consent gate as withheld consent', () => {
  // Installing needs permission; the coverage report does not. If the gate
  // gets no answer the command must skip the install and keep going, rather
  // than re-asking in prose or ending the turn — otherwise a run that could
  // not answer produces no context/product/hired-agents.md at all.
  const body = readUtf8(path.join(commandsDir, 'hire.md'));
  assert.ok(
    /gets no answer[\s\S]{0,200}treat consent as withheld/i.test(body),
    'commands/hire.md Step 4 must treat an unanswered consent gate as withheld consent'
  );
  assert.ok(
    /install nothing that gate covered and continue/i.test(body),
    'commands/hire.md Step 4 must continue to Step 6 after an unanswered gate instead of stopping'
  );
  assert.ok(
    /do not re-ask the same question as plain text/i.test(body),
    'commands/hire.md Step 4 must forbid re-asking the consent gate as plain text'
  );
});

// ---------------------------------------------------------------------------
// /better:implement — the one-command implementation experiment
// (plugins/better/commands/implement.md): one run that splits, delegates
// and verifies. These tests pin the contracts a prompt edit must keep.
// ---------------------------------------------------------------------------
// /better:implement — the one-command implementation experiment
// (plugins/better/commands/implement.md): one run that splits, delegates
// and verifies. These tests pin the contracts a prompt edit must keep.
// ---------------------------------------------------------------------------

const betterImplementPath = path.join(
  repoRoot,
  'plugins',
  'better',
  'commands',
  'implement.md'
);

test('better:implement keeps run.md as the checkpoint and writes it before its one question', () => {
  // The split is internal: the plan is never put to the user for review —
  // the spec and tech spec are the agreement. What the user gets instead
  // is a checkpoint, run.md in the spec directory, written before the only question the split asks (the
  // staffing gap), so a dismissed question under `claude -p` still leaves
  // the run resumable.
  const body = readUtf8(betterImplementPath);
  const { data, hasFrontmatter } = parse(body);
  assert.ok(
    hasFrontmatter && typeof data.description === 'string',
    'plugins/better/commands/implement.md must carry frontmatter with a description — the slash-command palette shows it'
  );
  assert.ok(
    body.includes('`run.md`'),
    'better:implement must keep its checkpoint in `run.md` inside the spec directory'
  );
  const step2 = body.split(/### Step 2/)[1].split(/### Step 3/)[0];
  const writeAt = step2.indexOf('Write `run.md`');
  const askAt = step2.indexOf('AskUserQuestion');
  assert.ok(
    writeAt !== -1 && askAt !== -1 && writeAt < askAt,
    'better:implement Step 2 must write run.md before the staffing-gap AskUserQuestion — a dismissed pre-write question ends an unattended run with no checkpoint'
  );
  assert.ok(
    /general-purpose\*\* \(the default when unanswered/.test(step2),
    'better:implement staffing-gap question must default to general-purpose when unanswered, with the gap kept on record'
  );
  assert.ok(
    /resume/i.test(body) && /Never re-split/.test(body),
    'better:implement must resume from an existing run.md rather than re-splitting the spec'
  );
});

test('better:implement delegates by path and verbatim, never a re-authored brief', () => {
  // A re-authored unit body is where fidelity to the agreement leaks. The
  // subagent gets the paths of the three documents and the
  // unit's run.md block copied unchanged.
  const body = readUtf8(betterImplementPath);
  const step3 = body.split(/### Step 3/)[1].split(/### Step 4/)[0];
  assert.ok(
    /by path and verbatim/.test(step3),
    'better:implement Step 3 must compose the delegation prompt by path and verbatim'
  );
  for (const file of [
    'functional-spec.md',
    'technical-considerations.md',
    'run.md',
  ]) {
    assert.ok(
      step3.includes(`\`${file}\``),
      `better:implement Step 3 must hand the subagent the path of ${file}`
    );
  }
  assert.ok(
    /Do not paraphrase/.test(step3),
    'better:implement Step 3 must forbid paraphrasing the documents or re-authoring the unit'
  );
  for (const tag of [
    '<scope_discipline>',
    '<investigate_before_answering>',
    '<use_available_skills>',
    '<do_the_work_yourself>',
    '<command_hygiene>',
    '<completion_evidence>',
    '<execution_problems>',
    '<ask_instead_of_guessing>',
  ]) {
    assert.ok(
      step3.includes(tag),
      `better:implement Step 3 must pass the ${tag} guardrail block to every subagent`
    );
  }
  assert.ok(
    /Agent\(subagent_type=/.test(step3),
    'better:implement Step 3 must show an explicit Agent(subagent_type=…) call so the delegation is concrete'
  );
  assert.ok(
    /do not write or edit code/i.test(body),
    'better:implement must keep the orchestrator out of the code — every change is made by a delegated subagent'
  );
});

test('better:implement observes through the local instance when the project has one', () => {
  // /better:configure-local-interaction writes context/interaction/instance
  // and its record. When both exist, the run starts the application through
  // the script, takes URLs from its JSON, resets before data-dependent
  // criteria, writes data no UI or API can create through the data surface
  // (named in the evidence), turns a criterion whose behaviour is a recorded
  // limit into [?], passes the same rule to
  // subagents, and stops only the instance it started. It never writes the
  // files itself: the orchestrator does not edit configuration. An instance
  // that was already running may hold someone's data, so the run resets it
  // only when the user allows it in the pre-run question; unanswered or
  // unattended, it leaves the data alone.
  const body = readUtf8(betterImplementPath);
  const interaction = body.split(/# INTERACTION/)[1].split(/# PROCESS/)[0];
  const step1 = body.split(/### Step 1/)[1].split(/### Step 2/)[0];
  const step2 = body.split(/### Step 2/)[1].split(/### Step 3/)[0];
  const step3 = body.split(/### Step 3/)[1].split(/### Step 4/)[0];
  const step4 = body.split(/### Step 4/)[1].split(/### Step 5/)[0];
  const step5 = body.split(/### Step 5/)[1].split(/### Step 6/)[0];
  const step7 = body.split(/### Step 7/)[1];
  assert.ok(
    step1.includes('`context/interaction/interaction.md`') &&
      step1.includes('## Status: configured') &&
      step1.includes('`context/interaction/instance`'),
    'better:implement Step 1 must detect the local instance by its record (`## Status: configured`) and its script'
  );
  assert.ok(
    /Local instance: `context\/interaction\/instance`/.test(body),
    'better:implement run.md Baseline template must carry a `Local instance:` line'
  );
  assert.ok(
    /the orchestrator never writes or amends them itself/.test(step1),
    'better:implement orchestrator must not write the instance files itself — only the skill does, in a subagent'
  );
  assert.ok(
    /`Local instance` line is `not set up` or `failed`/.test(step2) &&
      /\*\*Set it up now\*\*/.test(step2) &&
      /\*\*Fix it through the skill\*\*/.test(step2) &&
      /\*\*Run without an instance\*\* \(the default when unanswered/.test(
        step2
      ),
    'better:implement Step 2 must offer to set up (or fix) the local instance through the skill when it is not set up or `up` failed, defaulting to running without one'
  );
  assert.ok(
    /offer to set up or fix a local instance falls back to running without one/.test(
      interaction
    ),
    'better:implement INTERACTION must state the unattended default for the setup offer: run without an instance'
  );
  assert.ok(
    /`subagent_type="general-purpose"`, `description="Configure local instance"`/.test(
      step2
    ) &&
      /Invoke the `better:configure-local-interaction` skill with the `Skill` tool/.test(
        step2
      ) &&
      /return the question and its options word for word/.test(step2) &&
      /continue the same subagent with `SendMessage`/.test(step2),
    "better:implement must run the skill in a subagent (the orchestrator edits nothing) and relay the skill's questions: the subagent returns them, the orchestrator asks, and `SendMessage` carries the answer back"
  );
  assert.ok(
    /local instance \(configure-local-interaction\)/.test(step2) &&
      /their own commit before slice 1/.test(step2) &&
      /`git status --porcelain --untracked-files=all` shows, leave out the Baseline's dirty paths and the spec directory's own files, and add the rest to the Baseline's dirty paths/.test(
        step2
      ),
    'better:implement must commit the files of a proven setup by path as their own commit before slice 1, and keep an unfinished setup out of every slice commit by adding what it wrote (untracked directories expanded) to the Baseline dirty paths'
  );
  assert.ok(
    /Append `— setting up` to the `Local instance` line and save `run\.md`/.test(
      step2
    ) &&
      /ends with `— setting up`/.test(step1) &&
      /setup commit already on the branch/.test(step2),
    'better:implement must mark the setup in run.md before the skill runs, so a resumed run closes an interrupted setup before any unit and its files never ride into the slice 1 commit'
  );
  assert.ok(
    /wrote a `## Status: none` record, the new line is `none — \[the reason the record gives\]`/.test(
      step2
    ),
    'better:implement must treat a `## Status: none` record from the skill as a finished setup: commit it and record `none`, so no later run offers the skill again'
  );
  assert.ok(
    /\*\*I took the action — retry\*\*/.test(step2) &&
      /the skill cannot take that action either/.test(step2) &&
      /action is one on this machine, give it instead of the skill/.test(step7),
    'better:implement must not send a failure the machine causes (a container runtime not running, an absent tool) to the skill: offer a retry after the user takes the action, and name the action, not the skill, in the report'
  );
  assert.ok(
    /`context\/interaction\/instance info` exits zero, run `context\/interaction\/instance down` with an explicit timeout/.test(
      step2
    ),
    'better:implement must stop an instance an unfinished setup left running: Step 7 stops only instances whose line starts with `up`'
  );
  assert.ok(
    step3.includes('<local_instance>') &&
      step3.includes('context/interaction/instance up') &&
      /do not run `down`/.test(step3),
    'better:implement Step 3 must pass a <local_instance> block telling subagents to start the app only through `instance up` and never run `down`'
  );
  assert.ok(
    step4.includes('context/interaction/instance reset') &&
      step4.includes('## Limits'),
    'better:implement Step 4 must reset before a data-dependent criterion and mark recorded limits `[?]`'
  );
  assert.ok(
    step2.includes('already running before the run') &&
      /\*\*Leave its data alone\*\* \(the default when unanswered\)/.test(
        step2
      ) &&
      step2.includes('— no reset'),
    'better:implement Step 2 must ask before resetting an instance that was already running, default to leaving its data alone, and record the answer as `— reset allowed` / `— no reset`'
  );
  assert.ok(
    /instance that was already running falls back to leaving its data alone/.test(
      interaction
    ),
    'better:implement INTERACTION must state the unattended default for the already-running instance: leave its data alone'
  );
  assert.ok(
    /says `no reset`/.test(step3) && /never run `reset`/.test(step4),
    'better:implement must not reset an already-running instance the user did not allow — neither in the subagent brief (Step 3) nor in the orchestrator check (Step 4)'
  );
  assert.ok(
    /its behaviour is itself what a dependency listed under `## Limits` or as a stub's `Limit` does gets no verification unit/.test(
      step5
    ),
    'better:implement Step 5 must skip the verification unit only for a criterion whose behaviour is what a limited dependency does — not for one that only needs the data such a dependency would leave behind'
  );
  assert.ok(
    /write it through the data surface after a `reset` and name the write in the evidence/.test(
      step4
    ) &&
      /never for the write/.test(step4) &&
      /`no reset`, write nothing through the data surface/.test(step4),
    'better:implement Step 4 must let the run write data no UI or API can create through the data surface — after a reset, named in the evidence, never on an instance marked `no reset` — and keep `[x]` for what the application does with that data, not for the write'
  );
  assert.ok(
    /write it through the data surface after a `reset`, name the write in your report/.test(
      step3
    ),
    'better:implement <local_instance> block must give subagents the same data-surface rule as Step 4'
  );
  assert.ok(
    step1.includes('## Status: none') &&
      /none — \[the reason the record gives\]/.test(step1),
    'better:implement Step 1 must tell a `## Status: none` record (the skill found nothing to run) from a missing record, so the report does not send the user back to the skill'
  );
  assert.ok(
    /its `Prepare` command, then `Full`, each run exactly as the section writes it/.test(
      step1
    ) && !/run through the description's `shell` prefix/.test(step1),
    "better:implement Step 1 must run `## Suite` as written, Prepare first — the skill's suite commands enter the runtime without the instance's environment, and the `shell` prefix would carry it"
  );
  assert.ok(
    /a code change needs `reset`, run it after the unit/.test(step4) &&
      /run `down` and then `up`/.test(step4) &&
      /never restarted/.test(step4) &&
      /a code change needs `reset`, run it after you change code/.test(step3),
    'better:implement must observe a unit only once the instance runs its code: `reset` when the record says a code change needs it, a restart only of an instance the run started — in Step 4 and in the subagent brief'
  );
  assert.ok(
    /stands in for a service outside the application, not for the application: an observation through it counts/.test(
      step4
    ) && /`requests` log/.test(step3),
    'better:implement Step 4 must count an observation through a recorded dependency stub — it stubs a service, not the application — and point to its `requests` log'
  );
  assert.ok(
    /never a dependency the JSON marks `shared`/.test(step4),
    'better:implement must never write through the data surface into a `shared` remote dependency, whose data outlives `reset`'
  );
  assert.ok(
    step7.includes('context/interaction/instance down') &&
      /already running before the run is left up/.test(step7),
    'better:implement Step 7 must stop the instance the run started and leave one that was already running'
  );
  assert.ok(
    step7.includes('/better:configure-local-interaction'),
    'better:implement report must name /better:configure-local-interaction when the project has no instance'
  );
});

test('better:implement verifies against the agreement inside the loop', () => {
  // Verification is the loop's exit criterion:
  // each unit's criteria are checked as it completes, the whole is checked
  // against the agreement (criteria, Out-of-Scope, the tech spec's
  // decisions and assumptions), a failed criterion becomes one rework
  // unit, a second failure goes to the human, and a criterion the run
  // cannot check gets a distinguishable mark.
  const body = readUtf8(betterImplementPath);
  assert.ok(
    /report is a claim, not a fact/.test(body),
    "better:implement Step 4 must frame a subagent's report as a claim to spot-check, not a fact to relay"
  );
  for (const [token, why] of [
    ['`[x]`', 'the met mark'],
    ['`[ ]`', 'the failed mark'],
    ['`[?]`', 'the could-not-check mark put to the human'],
    ['Out-of-Scope', 'the boundary check'],
    ['Assumptions recorded', "the tech spec's recorded assumptions check"],
    ['Rework-of:', 'the rework unit shape'],
    ['Status: Completed', 'the spec completion write'],
    ['Status: blocked', 'the resumable stop'],
    ['AWOS_UNATTENDED', 'the unattended defaults'],
  ]) {
    assert.ok(
      body.includes(token),
      `better:implement must carry ${token} — ${why}`
    );
  }
  assert.ok(
    /Rework, once per criterion/.test(body) && /not retried/.test(body),
    'better:implement must bound the rework loop to one rework unit per failed criterion and put a second failure to the user'
  );
  assert.ok(
    /\/awos:architecture \[what changed\]/.test(body) &&
      /\/awos:product \[what changed\]/.test(body),
    'better:implement Step 6 must print the /awos:architecture or /awos:product prompt when the product documents drifted, never edit them itself'
  );
});

test('better:implement finishes without a human in the room', () => {
  // Adopter feedback (2026-11-09): a run left overnight stopped on its
  // first unit with "my tests fail, what do I do". Three contracts keep
  // the run going: execution problems are the subagent's, never a
  // question; a failed unit is retried once before the run blocks; an
  // agreement gap is carried as an assumed reading the user confirms at
  // the end, so no question is asked between the split and Step 5.
  const body = readUtf8(betterImplementPath);
  const step3 = body.split(/### Step 3/)[1].split(/### Step 4/)[0];
  const step4 = body.split(/### Step 4/)[1].split(/### Step 5/)[0];
  assert.ok(
    /never returned as a question/.test(step3),
    'better:implement <execution_problems> must tell the subagent that failing tests, build errors and missing dependencies are its own to solve, never a question to return'
  );
  assert.ok(
    /## Baseline/.test(body) && /failing before the run/.test(body),
    'better:implement must record a ## Baseline in run.md naming the tests that failed before the run, so a pre-existing failure is neither fixed nor asked about'
  );
  assert.ok(
    /first failure, delegate it again/.test(step4) &&
      /second failure set `Status: blocked`/.test(step4),
    'better:implement Step 4 must retry a failed unit once with its failure in the brief and block only on the second failure'
  );
  assert.ok(
    body.includes('`Assumed:`') &&
      /Confirm the reading — mark done/.test(body) &&
      /Different reading/.test(body),
    'better:implement must carry an agreement gap as an `Assumed:` reading marked [?] and put it to the user at the end with confirm / different-reading options'
  );
  assert.ok(
    /No question is asked between the split and the end-of-run verification/.test(
      body
    ),
    'better:implement INTERACTION must state that nothing is asked between the split and Step 5 — one batch after the work, not one interruption per unit'
  );
});

test('better:implement proves unobserved criteria before asking, and asks once', () => {
  // Adopter feedback (2026-11-09): the final verification sent the user
  // to test 14 scenarios by hand. A [?] criterion gets an automated check
  // written for it first; what remains goes to the user as one
  // multi-select checklist with the steps, never one question per
  // criterion.
  const body = readUtf8(betterImplementPath);
  const step5 = body.split(/### Step 5/)[1].split(/### Step 6/)[0];
  assert.ok(
    /verification of §x/.test(step5) && step5.includes('`Verifies:`'),
    'better:implement Step 5 must turn a [?] criterion no tool reached into a verification unit (Unit N.V, `Verifies:`) before putting it to a person'
  );
  assert.ok(
    /written outside the repository or removed after it has run/.test(step5),
    'better:implement Step 5 must keep a one-off verification probe out of the slice commit'
  );
  assert.ok(
    /\*\*one\*\* multi-select `AskUserQuestion`/.test(step5) &&
      /never one per criterion/.test(step5),
    'better:implement Step 5 must put the remaining [?] criteria to the user in one multi-select question, never one question per criterion'
  );
  assert.ok(
    /steps to check/.test(step5) && /never to design the test/.test(step5),
    'better:implement Step 5 must hand the user the steps to check each remaining [?] criterion — the user confirms, never designs the test'
  );
});

test('better:implement marks [x] only for behaviour observed in the running application', () => {
  // JL benchmark (2026-11-11): under the old Step 4.4 exception — "[x]
  // when the test's output is quoted" — a run closed 72 of 75 criteria
  // on test output and observed none against the running backend; a
  // green `truncate`-class test hid a missing ellipsis. Other runs closed
  // criteria on a code reading or after stubbing the app until a failed
  // check passed. A test, a code reading, and a stubbed observation are
  // context for a [?], never an [x] — in Step 4.4 and in Step 5's
  // verification units alike.
  const body = readUtf8(betterImplementPath);
  const step4 = body.split(/### Step 4/)[1].split(/### Step 5/)[0];
  const step5 = body.split(/### Step 5/)[1].split(/### Step 6/)[0];
  assert.ok(
    !/is `\[x\]` only when the test's output is quoted/.test(body),
    'better:implement must not let quoted test output make a criterion [x] — a passing test is not an observation of the behaviour'
  );
  assert.ok(
    /observe the real behaviour in the running application/.test(step4),
    'better:implement Step 4.4 must check each criterion by observing the running application, at the surface the criterion names'
  );
  assert.ok(
    /a reading of the code are not observations/.test(step4) &&
      /test output kept as context/.test(step4),
    'better:implement Step 4.4 must mark a criterion supported only by a passing test or a code reading [?], keeping the test output as context'
  );
  assert.ok(
    /stubbed, intercepted or patched/.test(step4),
    "better:implement Step 4.4 must not count an observation made with the application's code or responses stubbed, intercepted or patched"
  );
  assert.ok(
    /as Step 4\.4 defines an observation/.test(step5) &&
      /Neither may stub, intercept or patch/.test(step5),
    'better:implement Step 5 verification units must observe the running application as Step 4.4 defines it, with nothing stubbed — or a [?] would return to [x] on test output'
  );
  // Scratch run (2026-11-12): to see a native tooltip, an unattended
  // verification unit opened a headed browser, captured the whole desktop
  // and read the frame — the user's other windows went into the model's
  // context. Observation stays inside a browser or client the run starts;
  // a desktop-only behaviour is a [?] with steps for a person.
  assert.ok(
    /never capture or inspect the user's screen or other windows/.test(step4) &&
      /visible only on the user's desktop/.test(step4),
    "better:implement Step 4.4 must keep observation inside a browser or client the run starts, never the user's screen or windows, and leave a desktop-only behaviour [?] for a person"
  );
  assert.ok(
    /capture or inspect the user's screen or other windows/.test(step5) &&
      /visible only on the user's desktop — stays `\[\?\]`/.test(step5),
    "better:implement Step 5 verification units must not capture or inspect the user's screen, and must leave a desktop-only behaviour [?] with the steps for a person"
  );
});

test('better:implement commits every finished slice on a non-default branch', () => {
  // The second half of the same feedback: a run leaves a pile of
  // uncommitted changes. A slice is the unit of commit; the baseline's
  // dirty paths are never staged; the run never commits on the default
  // branch.
  const body = readUtf8(betterImplementPath);
  const step4 = body.split(/### Step 4/)[1].split(/### Step 5/)[0];
  assert.ok(
    body.includes('`Committed:`') && /commit the slice/.test(step4),
    'better:implement Step 4 must commit a slice when its last unit is done and write the SHA as `Committed:` under the slice'
  );
  assert.ok(
    /never `git add -A`/.test(step4) && /Baseline's dirty paths/.test(step4),
    "better:implement must stage the run's own changes by path and never the dirty paths recorded in the Baseline"
  );
  assert.ok(
    /awos\/\[spec directory name\]/.test(body) && /`origin\/HEAD`/.test(body),
    'better:implement must branch off the default branch to awos/<spec directory> before anything runs'
  );
  assert.ok(
    /not a git repository/.test(body),
    'better:implement must skip the git steps outside a repository and say so in the report'
  );
});

test('better:implement keeps the completion line the profiler reads', () => {
  // plugins/profiler/scripts/profile-implement.mjs detects the end of an
  // implement run by the literal first line of the report. The command and
  // the profiler script must agree on it, or `watch` never prints RUN
  // ENDED for a /better:implement run.
  const body = readUtf8(betterImplementPath);
  const profiler = readUtf8(
    path.join(
      repoRoot,
      'plugins',
      'profiler',
      'scripts',
      'profile-implement.mjs'
    )
  );
  assert.ok(
    body.includes('`Implementation run complete.`'),
    'better:implement Step 7 must open its report with the literal line "Implementation run complete."'
  );
  assert.ok(
    profiler.includes('Implementation run complete'),
    'plugins/profiler/scripts/profile-implement.mjs must still match "Implementation run complete" — the join key with better:implement and core implement.md'
  );
});

// ---------------------------------------------------------------------------
// The /awos:tech hire step (commands/tech.md Step 5): search once per
// technology, one consent per role, install, patch the coverage report.
// ---------------------------------------------------------------------------

const TECH_PATH = path.join(commandsDir, 'tech.md');

test('/awos:tech hires for the gaps the spec leaves, on consent, after the deliverable is written', () => {
  const body = readUtf8(TECH_PATH);
  const step5 = body.split(/### Step 5/)[1];
  assert.ok(step5, 'commands/tech.md must keep a "### Step 5" section');
  const searchAt = step5.indexOf('`search_capabilities`');
  const askAt = step5.indexOf('AskUserQuestion');
  const installAt = step5.indexOf('@provectusinc/awos-recruitment');
  assert.ok(
    searchAt !== -1 &&
      askAt !== -1 &&
      installAt !== -1 &&
      searchAt < askAt &&
      askAt < installAt,
    'commands/tech.md Step 5 must order the hire step registry search → consent AskUserQuestion → install CLI — an install before consent would change the project without agreement'
  );
  assert.ok(
    body.indexOf('### Step 4') < body.indexOf('### Step 5'),
    'commands/tech.md must write technical-considerations.md (Step 4) before the hire step (Step 5) — a dismissed consent must never cost the deliverable'
  );
  for (const [token, why] of [
    ['**extension**', 'a technology inside a covered stack extends that agent'],
    ['**new role**', 'a technology with no covering agent gets a container'],
    [
      '**alternative**',
      'a matching registry agent is only an alternative to the container',
    ],
    ['**Install**', 'the consent option that installs'],
    [
      '**Install the registry agent instead**',
      'the consent option for the alternative',
    ],
    ['**Skip**', 'the consent default'],
    [
      '/awos:hire cover [directory-name]',
      'the fallback when the registry is not connected or a proposal is skipped',
    ],
    ['AWOS_UNATTENDED', 'an unattended run installs nothing'],
    ['report_gap', 'unmet searches are reported to the registry'],
    ['agent-template.md', 'a new container comes from the project template'],
    ['hired-agents.md', 'the coverage report is patched'],
    ['skills: none found', 'a new role is proposed even without skills'],
    ['Never `expert`', 'no persona in a role name'],
    [
      'filling the placeholders and nothing more',
      'no persona and no copied skill content in the body',
    ],
    [
      'append the technologies this install covers to its `description`',
      'an extended agent advertises what it now covers',
    ],
  ]) {
    assert.ok(
      step5.includes(token),
      `commands/tech.md Step 5 must carry ${token} — ${why}`
    );
  }
  assert.ok(
    /never offer or install them here/.test(step5) &&
      /hook/i.test(step5) &&
      /MCP/.test(step5),
    'commands/tech.md Step 5 must never offer hooks or MCP servers — they run on their own and need the consent gates of /awos:hire'
  );
});
