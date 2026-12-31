'use strict';

// Contract tests for the evals plugin's deterministic script
// (plugins/evals/scripts/evals.mjs). A synthetic repository is built in a
// temp dir with the shapes the script has to read: a spec whose fix amended
// it, a spec linked only through the `Committed:` lines of its run.md (a
// plain commit, a merge commit, and a squash that rewrote the sha), a tooling
// fix and a fix of code no spec wrote. Each verb is then run as a user would
// run it and its output is checked against what the fixture was built to
// produce.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = path.join(__dirname, '..');
const script = path.join(repoRoot, 'plugins', 'evals', 'scripts', 'evals.mjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'awos-evals-'));
const repo = path.join(tmp, 'project');
const trees = path.join(tmp, 'trees');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

let day = 0;
function git(...args) {
  const date = `2026-01-${String(day).padStart(2, '0')}T12:00:00+0000`;
  const r = spawnSync(
    'git',
    [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ],
    {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    }
  );
  assert.equal(
    r.status,
    0,
    `fixture: git ${args.join(' ')} failed: ${r.stderr}`
  );
  return r.stdout.trim();
}
function write(rel, text) {
  const file = path.join(repo, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
function commit(message) {
  day++;
  git('add', '-A');
  git('commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
}
function evals(...args) {
  const r = spawnSync('node', [script, ...args], {
    cwd: repo,
    encoding: 'utf8',
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
}
const readCase = (id) =>
  JSON.parse(
    fs.readFileSync(
      path.join(repo, 'context', 'evals', 'cases', id, 'case.json'),
      'utf8'
    )
  );

const SPEC1 = 'context/spec/001-PROJ-10-greeting';
const SPEC2 = 'context/spec/002-export';
const SPEC3 = 'context/spec/003-tags';
const SPEC4 = 'context/spec/004-sum';
const CRITERION = 'When the name is empty, the page shows "Hello, guest".';
const sha = {};

// ---- the fixture --------------------------------------------------------
fs.mkdirSync(repo, { recursive: true });
git('init', '-q', '-b', 'main');

write('README.md', '# project\n');
write('.eslintrc.json', '{ "root": true }\n');
write('src/base.js', 'export const label = "Bsae";\nexport const one = 1;\n');
sha.root = commit('chore: first commit');

write(
  `${SPEC1}/functional-spec.md`,
  '# Greeting\n\n- The page greets the user by name.\n'
);
write(
  `${SPEC1}/technical-considerations.md`,
  '# Tech\n\n- greet() builds the text.\n'
);
write(
  'src/greet.js',
  'export function greet(name) {\n  return "Hello, " + name;\n}\n'
);
sha.greeting = commit('PROJ-10: feat — greeting');

write(
  'src/greet.js',
  'export function greet(name) {\n  return "Hello, " + (name || "guest");\n}\n'
);
write(
  `${SPEC1}/functional-spec.md`,
  `# Greeting\n\n- The page greets the user by name.\n- ${CRITERION}\n`
);
sha.fixGreeting = commit('PROJ-11: fix — greet a user with an empty name');

write(
  `${SPEC2}/functional-spec.md`,
  '# Export\n\n- The report shows a total.\n'
);
write(
  `${SPEC2}/technical-considerations.md`,
  '# Tech\n\n- total() sums the rows.\n'
);
sha.exportSpec = commit('docs: spec for the export');

// The code of spec 002 touches no spec directory and names no ticket: only
// run.md links it to its spec.
write(
  'src/report.js',
  'export function total(rows) {\n  return rows.reduce((a, b) => a + b, 0);\n}\n'
);
sha.exportCode = commit('feat: export report');

write(
  `${SPEC2}/run.md`,
  [
    '# Run: 002-export',
    '',
    '- Started: 2026-01-05',
    '- Status: blocked',
    '',
    '## Slice 1: the total',
    '',
    `- Committed: ${sha.exportCode.slice(0, 9)}`,
    '',
    '### Unit 1.1 — total',
    '',
    '- State: done',
    '',
    '## Open',
    '',
    '- Failed twice: §2.3 "The total rounds to cents" — the agreement does not say which rounding.',
    '- Staffing: Unit 1.1 — no installed agent covers reports.',
    '',
  ].join('\n')
);
sha.exportRun = commit('docs: run record of the export');

write(
  'src/report.js',
  'export function total(rows) {\n  return Math.round(rows.reduce((a, b) => a + b, 0) * 100) / 100;\n}\n'
);
sha.fixExport = commit('fix: the report total rounds to cents');

write('.eslintrc.json', '{ "root": true, "env": { "node": true } }\n');
sha.fixTooling = commit('fix(ci): eslint reads the node globals');

write('src/base.js', 'export const label = "Base";\nexport const one = 1;\n');
sha.fixOld = commit('fix: typo in the base label');

// A squash merge rewrote the slice commit: the sha in run.md resolves to
// nothing, and the commit that carried run.md is the origin.
write(`${SPEC3}/functional-spec.md`, '# Tags\n\n- A tag has a name.\n');
write(
  `${SPEC3}/run.md`,
  '# Run: 003-tags\n\n- Status: complete\n\n## Slice 1: tags\n\n- Committed: 1234567\n'
);
write('src/tags.js', 'export const tag = (name) => ({ name });\n');
sha.tags = commit('feat: tags');

write('src/tags.js', 'export const tag = (name) => ({ name: name.trim() });\n');
sha.fixTags = commit('hotfix: a tag name has no spaces around it');

// A merge commit: the slice commit sits off the first-parent line, where
// blame --first-parent names the merge.
git('switch', '-q', '-c', 'awos/004-sum');
write('src/sum.js', 'export const sum = (xs) => xs.reduce((a, b) => a + b);\n');
sha.sumSlice = commit('slice 1: sum');
write(
  `${SPEC4}/functional-spec.md`,
  '# Sum\n\n- The sum of a list is shown.\n'
);
write(
  `${SPEC4}/run.md`,
  `# Run: 004-sum\n\n- Status: complete\n\n## Slice 1: sum\n\n- Committed: ${sha.sumSlice.slice(0, 7)}\n`
);
commit('docs: run record of the sum');
git('switch', '-q', 'main');
day++;
git(
  'merge',
  '-q',
  '--no-ff',
  '-m',
  "Merge branch 'awos/004-sum'",
  'awos/004-sum'
);
sha.sumMerge = git('rev-parse', 'HEAD');

write(
  'src/sum.js',
  'export const sum = (xs) => xs.reduce((a, b) => a + b, 0);\n'
);
sha.fixSum = commit('fix: the sum of an empty list is zero');

// A spec delivered in increments: the second increment amends the spec, and
// its code has the bug.
write(
  `${SPEC1}/functional-spec.md`,
  `# Greeting\n\n- The page greets the user by name.\n- ${CRITERION}\n- The header shows the greeting.\n`
);
write('src/header.js', 'export const header = (name) => "Hello, " + name;\n');
sha.increment = commit('PROJ-12: feat — the greeting in the header');

write(
  'src/header.js',
  'export const header = (name) => "Hello, " + (name || "guest");\n'
);
sha.fixHeader = commit('PROJ-13: fix — the header greets an empty name');

// ---- find ----------------------------------------------------------------
test('find links each fix to the spec whose commit wrote the repaired lines', () => {
  const json = path.join(tmp, 'candidates.json');
  const r = evals('find', '--json', json);
  assert.equal(
    r.status,
    0,
    `find must exit 0 on a repository with specs: ${r.err}`
  );
  const { summary, candidates, openItems, runMdSpecs } = JSON.parse(
    fs.readFileSync(json, 'utf8')
  );
  const byFix = new Map(candidates.map((c) => [c.fix, c]));

  assert.deepEqual(
    [...byFix.keys()].sort(),
    [
      sha.fixGreeting,
      sha.fixExport,
      sha.fixTags,
      sha.fixSum,
      sha.fixHeader,
    ].sort(),
    'the candidates must be exactly the five product fixes of lines a spec commit wrote — not the tooling fix, not the fix of code older than every spec'
  );
  assert.equal(
    summary.fixes,
    7,
    'every commit titled fix or hotfix is counted as a fix'
  );
  assert.equal(
    summary.toolingFixes,
    1,
    'the eslint fix is tooling and is never a candidate'
  );

  const greeting = byFix.get(sha.fixGreeting).links[0];
  assert.equal(
    greeting.spec,
    '001-PROJ-10-greeting',
    'git source: the origin commit changed the spec directory'
  );
  assert.equal(
    greeting.how,
    'touched',
    'a spec without run.md is linked by the path heuristic'
  );
  assert.equal(
    greeting.origin,
    sha.greeting,
    'the origin is the commit blame names for the repaired line'
  );
  assert.equal(
    greeting.days,
    1,
    'days after is the committer-date distance between origin and fix'
  );
  assert.deepEqual(
    greeting.answer,
    [`${SPEC1}/functional-spec.md`],
    'a fix that amended the spec carries the amended file as its answer key'
  );

  const exported = byFix.get(sha.fixExport).links[0];
  assert.equal(
    exported.spec,
    '002-export',
    'run.md source: the origin commit is the `Committed:` sha of the spec'
  );
  assert.equal(exported.how, 'run.md', 'the link must say it came from run.md');
  assert.deepEqual(
    exported.answer,
    [],
    'a fix that left the spec alone has no answer key'
  );

  assert.equal(
    byFix.get(sha.fixTags).links[0].how,
    'run.md',
    'when the `Committed:` sha no longer exists (squash merge), the commit that carried run.md is the origin'
  );
  const sum = byFix.get(sha.fixSum).links[0];
  assert.equal(
    sum.how,
    'run.md',
    'a slice commit off the first-parent line links through its merge commit'
  );
  assert.equal(
    sum.origin,
    sha.sumMerge,
    'blame --first-parent names the merge commit as the origin'
  );

  const runs = new Map(runMdSpecs.map((s) => [s.spec, s]));
  assert.deepEqual(
    [runs.get('002-export').commits, runs.get('002-export').unresolved],
    [1, 0],
    'a `Committed:` sha that exists is resolved, not replaced by the fallback'
  );
  assert.equal(
    runs.get('003-tags').unresolved,
    1,
    'an unknown `Committed:` sha is reported as unresolved'
  );
  assert.equal(
    runs.get('004-sum').unresolved,
    0,
    'a slice commit behind a merge commit is resolved'
  );

  assert.deepEqual(
    openItems,
    [
      {
        spec: '002-export',
        text: 'Failed twice: §2.3 "The total rounds to cents" — the agreement does not say which rounding.',
      },
    ],
    'only the "Failed twice" lines of run.md `## Open` are listed, not staffing gaps'
  );
  for (const heading of [
    '## Summary',
    '## Candidates',
    '## Open items in run.md',
    '## Limits',
  ])
    assert.ok(
      r.out.includes(heading),
      `the find report must carry the "${heading}" section`
    );
  assert.ok(
    r.out.includes('The precision of the links is not measured'),
    'the find report must say that link precision is not measured'
  );
});

test('card shows the origin, the linked spec and the spec text the fix added', () => {
  const r = evals('card', sha.fixGreeting.slice(0, 10));
  assert.equal(r.status, 0, `card must accept a short sha: ${r.err}`);
  assert.ok(
    r.out.includes('PROJ-10: feat — greeting'),
    'the card names the origin commit by title'
  );
  assert.ok(
    r.out.includes('### 001-PROJ-10-greeting'),
    'the card names the linked spec'
  );
  assert.ok(
    r.out.includes(`+- ${CRITERION}`),
    'the card shows the line the fix added to the spec — the answer key'
  );
});

// ---- keep / drop / list ----------------------------------------------------
test('keep writes a case with the tree to start from; drop and find remember the decision', () => {
  const noClass = evals('keep', '--fix', sha.fixGreeting, '--question', 'q');
  assert.equal(
    noClass.status,
    2,
    "keep without --class must fail: the class is the user's triage decision"
  );

  const r = evals(
    'keep',
    '--fix',
    sha.fixGreeting,
    '--class',
    'business',
    '--question',
    'Does the spec say what the page shows for an empty name?',
    '--input',
    'Greet the user by name on the page.',
    '--lesson',
    'A text built from user data has a criterion for the empty value.'
  );
  assert.equal(r.status, 0, `keep must write the case: ${r.err}`);
  const c = readCase('proj-11');
  assert.equal(
    c.base,
    sha.root,
    'a business case starts from the commit before the functional spec was written'
  );
  assert.equal(
    c.specCommit,
    sha.greeting,
    'specCommit is the commit that first wrote the document'
  );
  assert.equal(
    c.amendment,
    false,
    'a spec the origin commit first wrote is not an amendment'
  );
  assert.equal(c.origin, sha.greeting, 'the case records the origin commit');
  assert.equal(
    c.command,
    '/awos:spec',
    'a business case regenerates the functional spec'
  );
  assert.deepEqual(
    c.scrub,
    ['PROJ-11'],
    "the scrub list holds the fix's ticket, not the spec's own ticket"
  );
  assert.deepEqual(
    c.answer,
    [`${SPEC1}/functional-spec.md`],
    'the case carries the answer key paths'
  );

  assert.equal(
    evals(
      'keep',
      '--fix',
      sha.fixGreeting,
      '--class',
      'business',
      '--question',
      'q'
    ).status,
    2,
    'keep must not replace an existing case without --force'
  );

  assert.equal(
    evals('drop', '--fix', sha.fixTags, '--reason', 'cosmetic').status,
    0,
    'drop must record a reason for a candidate'
  );
  const json = path.join(tmp, 'after-triage.json');
  evals('find', '--json', json);
  const status = new Map(
    JSON.parse(fs.readFileSync(json, 'utf8')).candidates.map((x) => [
      x.fix,
      x.status,
    ])
  );
  assert.equal(
    status.get(sha.fixGreeting),
    'kept: proj-11',
    'find marks a kept candidate with its case id'
  );
  assert.equal(
    status.get(sha.fixTags),
    'dropped',
    'find marks a dropped candidate'
  );
  assert.equal(
    status.get(sha.fixExport),
    'new',
    'an untriaged candidate stays new'
  );
});

// ---- setup -------------------------------------------------------------------
test('setup builds a tree from before the spec, with no history and no answer', () => {
  const dir = path.join(trees, 'before-1');
  const r = evals('setup', '--case', 'proj-11', '--dir', dir);
  assert.equal(r.status, 0, `setup must build the tree: ${r.err}`);
  assert.ok(
    fs.existsSync(path.join(dir, 'src', 'base.js')),
    'the tree holds the code of the base commit'
  );
  assert.ok(
    !fs.existsSync(path.join(dir, 'src', 'greet.js')),
    'the tree must not hold the implementation the spec produced'
  );
  assert.ok(
    !fs.existsSync(path.join(dir, SPEC1)),
    'the tree must not hold the spec the run has to write'
  );
  const log = spawnSync('git', ['-C', dir, 'log', '--format=%s'], {
    encoding: 'utf8',
  }).stdout.trim();
  assert.equal(
    log,
    'eval base',
    'the tree has one commit and no history: a run cannot read the fix from git'
  );
  assert.equal(
    fs.readFileSync(`${dir}.prompt.txt`, 'utf8').trim(),
    '/awos:spec Greet the user by name on the page.',
    'the prompt file holds the command and the original request, outside the tree'
  );
  assert.ok(
    /AWOS_UNATTENDED=1 claude -p/.test(r.out),
    'setup prints the unattended command to run in the tree'
  );
  assert.ok(
    /--permission-mode acceptEdits --allowedTools .*'Bash\(\.awos\/scripts\/\*\)'/.test(
      r.out
    ),
    'the printed command allows file edits and the AWOS scripts: a headless run denies every tool that would prompt'
  );
  assert.ok(
    !/dangerously-skip-permissions/.test(r.out),
    'the printed command never turns every permission check off'
  );

  assert.equal(
    evals('setup', '--case', 'proj-11', '--dir', path.join(repo, 'inside'))
      .status,
    2,
    'setup must refuse a tree inside the repository, where the fix is readable'
  );
  assert.equal(
    evals(
      'setup',
      '--case',
      'proj-11',
      '--dir',
      path.join(trees, 'x'),
      '--with',
      'context/evals'
    ).status,
    2,
    'setup must refuse to copy the cases into the tree: they hold the answers'
  );
});

test('setup gives the tree the AWOS of the working tree, not the one of the base commit', () => {
  // The project "installs" a newer AWOS after the base commit: the working
  // tree holds a spec command that the base commit does not have.
  write('.awos/commands/spec.md', '# spec command, the version under test\n');
  write('.claude/commands/awos/spec.md', '@.awos/commands/spec.md\n');
  const dir = path.join(trees, 'awos-current');
  const r = evals('setup', '--case', 'proj-11', '--dir', dir);
  assert.equal(r.status, 0, `setup must build the tree: ${r.err}`);
  assert.equal(
    fs.readFileSync(path.join(dir, '.awos', 'commands', 'spec.md'), 'utf8'),
    '# spec command, the version under test\n',
    'a before tree, with no --with, still runs the commands installed in the working tree: the context fix must be the only difference between before and after'
  );
  assert.ok(
    fs.existsSync(path.join(dir, '.claude', 'commands', 'awos', 'spec.md')),
    'the wrappers come with the commands'
  );
  assert.ok(
    /AWOS: the working tree's \.awos/.test(r.out),
    'setup says which AWOS the tree runs'
  );

  const old = path.join(trees, 'awos-base');
  const b = evals('setup', '--case', 'proj-11', '--dir', old, '--base-awos');
  assert.equal(b.status, 0, `setup --base-awos must build the tree: ${b.err}`);
  assert.ok(
    !fs.existsSync(path.join(old, '.awos')),
    '--base-awos keeps what the base commit had, here no AWOS at all'
  );
  fs.rmSync(path.join(repo, '.awos'), { recursive: true });
  fs.rmSync(path.join(repo, '.claude'), { recursive: true });
});

test('setup --with copies the context fix and removes the lines that name the bug', () => {
  write(
    'context/product/lessons.md',
    '# Lessons\n\n- A text built from user data has a criterion for the empty value.\n- Source: PROJ-11, the empty name.\n'
  );
  const dir = path.join(trees, 'after-1');
  const r = evals(
    'setup',
    '--case',
    'proj-11',
    '--dir',
    dir,
    '--with',
    'context/product/lessons.md'
  );
  assert.equal(r.status, 0, `setup --with must build the tree: ${r.err}`);
  const lessons = fs.readFileSync(
    path.join(dir, 'context', 'product', 'lessons.md'),
    'utf8'
  );
  assert.ok(
    lessons.includes('criterion for the empty value'),
    'the context fix is copied from the working tree'
  );
  assert.ok(
    !lessons.includes('PROJ-11'),
    'a line that names the fix ticket is removed from the copied file'
  );
  assert.ok(
    /removed 1 lines/.test(r.out),
    'setup reports how many lines it removed'
  );
});

test('a technical case keeps the functional spec and drops the technical one', () => {
  const r = evals(
    'keep',
    '--fix',
    sha.fixExport,
    '--class',
    'technical',
    '--id',
    'rounding',
    '--question',
    'Does the technical spec say how the total is rounded?'
  );
  assert.equal(r.status, 0, `keep must write a technical case: ${r.err}`);
  const c = readCase('rounding');
  assert.equal(
    c.base,
    sha.fixGreeting,
    'a technical case starts from the commit before the technical spec was written'
  );
  assert.equal(
    c.link,
    'run.md',
    'the case records that run.md linked the fix to the spec'
  );
  const dir = path.join(trees, 'tech-1');
  assert.equal(
    evals('setup', '--case', 'rounding', '--dir', dir).status,
    0,
    'setup must build a technical tree without an input'
  );
  assert.ok(
    fs.existsSync(path.join(dir, SPEC2, 'functional-spec.md')),
    'the functional spec stays: it is the input of the technical spec'
  );
  assert.ok(
    !fs.existsSync(path.join(dir, SPEC2, 'technical-considerations.md')),
    'the technical spec is absent: the run has to write it'
  );
  assert.ok(
    !fs.existsSync(path.join(dir, 'src', 'report.js')),
    'the implementation is absent'
  );
  assert.equal(
    fs.readFileSync(`${dir}.prompt.txt`, 'utf8').trim(),
    '/awos:tech 002-export',
    'a technical case runs the tech command on the spec'
  );
});

test('an infrastructure case is recorded and never run; a business case needs its input', () => {
  assert.equal(
    evals(
      'keep',
      '--fix',
      sha.fixSum,
      '--class',
      'infrastructure',
      '--id',
      'infra',
      '--question',
      'n/a'
    ).status,
    0,
    'keep must record an infrastructure case'
  );
  const infra = evals(
    'setup',
    '--case',
    'infra',
    '--dir',
    path.join(trees, 'infra')
  );
  assert.equal(infra.status, 2, 'setup must refuse an infrastructure case');
  assert.ok(
    /recorded only/.test(infra.err),
    'the refusal says the case is recorded only'
  );

  evals(
    'keep',
    '--fix',
    sha.fixSum,
    '--class',
    'business',
    '--id',
    'no-input',
    '--question',
    'q?'
  );
  const noInput = evals(
    'setup',
    '--case',
    'no-input',
    '--dir',
    path.join(trees, 'no-input')
  );
  assert.equal(
    noInput.status,
    2,
    'setup must refuse a business case with no original request'
  );
  assert.ok(
    /has no input/.test(noInput.err),
    'the refusal names the missing input'
  );

  const control = evals(
    'keep',
    '--control',
    '--spec',
    '001-PROJ-10-greeting',
    '--class',
    'business',
    '--question',
    'q?',
    '--input',
    'x'
  );
  assert.equal(
    control.status,
    0,
    `keep --control must write a case with no fix: ${control.err}`
  );
  assert.equal(
    readCase('control-001-proj-10-greeting').fix,
    null,
    'a control case has no fix commit'
  );
});

test('a spec delivered in increments starts from before the amendment the bug came with', () => {
  const r = evals(
    'keep',
    '--fix',
    sha.fixHeader,
    '--class',
    'business',
    '--id',
    'header',
    '--question',
    'Does the spec say what the header shows for an empty name?',
    '--input',
    'Show the greeting in the header too.'
  );
  assert.equal(r.status, 0, `keep must write the case: ${r.err}`);
  const c = readCase('header');
  assert.equal(
    c.specCommit,
    sha.increment,
    'specCommit is the last change of the spec at or before the origin — the amendment, not the first version'
  );
  assert.equal(
    c.amendment,
    true,
    'the case records that the spec version is an amendment'
  );
  assert.equal(
    c.base,
    sha.fixSum,
    'the run starts from the commit before the amendment'
  );

  const dir = path.join(trees, 'header-1');
  assert.equal(
    evals('setup', '--case', 'header', '--dir', dir).status,
    0,
    'setup must build the tree of an amended spec'
  );
  const earlier = fs.readFileSync(
    path.join(dir, SPEC1, 'functional-spec.md'),
    'utf8'
  );
  assert.ok(
    earlier.includes(CRITERION) && !earlier.includes('The header shows'),
    'the tree keeps the spec in its version before the amendment: that is what the run has to extend'
  );
  assert.ok(
    fs.existsSync(path.join(dir, 'src', 'greet.js')),
    'the code of the earlier increment is in the tree'
  );
  assert.ok(
    !fs.existsSync(path.join(dir, 'src', 'header.js')),
    'the code of the buggy increment is not'
  );
});

test('lesson adds the rule of a kept case to the file the spec commands read', () => {
  const file = path.join(repo, 'context', 'product', 'lessons.md');
  fs.rmSync(file, { force: true });
  const r = evals('lesson', '--case', 'proj-11');
  assert.equal(r.status, 0, `lesson must write the rule: ${r.err}`);
  let text = fs.readFileSync(file, 'utf8');
  const functional = text
    .split('## Functional spec')[1]
    .split('## Technical spec')[0];
  assert.ok(
    functional.includes(
      '- A text built from user data has a criterion for the empty value. (case: proj-11)'
    ),
    'a business case puts its rule under "Functional spec", the section /awos:spec reads, with the case id'
  );
  assert.ok(
    !text.includes('PROJ-11'),
    'the rule line never names the fix ticket: setup would scrub the line'
  );

  evals('lesson', '--case', 'proj-11');
  text = fs.readFileSync(file, 'utf8');
  assert.equal(
    text.split('(case: proj-11)').length - 1,
    1,
    'adding the rule of the same case twice keeps one line'
  );

  evals(
    'keep',
    '--fix',
    sha.fixExport,
    '--class',
    'technical',
    '--id',
    'rounding',
    '--force',
    '--question',
    'Does the technical spec say how the total is rounded?',
    '--lesson',
    'A computed amount names its rounding.'
  );
  assert.equal(
    evals('lesson', '--case', 'rounding').status,
    0,
    'lesson must accept a technical case'
  );
  text = fs.readFileSync(file, 'utf8');
  assert.ok(
    text
      .split('## Technical spec')[1]
      .includes('- A computed amount names its rounding. (case: rounding)'),
    'a technical case puts its rule under "Technical spec", the section /awos:tech reads'
  );
  assert.ok(
    text
      .split('## Functional spec')[1]
      .split('## Technical spec')[0]
      .includes('(case: proj-11)'),
    'adding a technical rule leaves the functional rules in place'
  );

  assert.equal(
    evals('lesson', '--case', 'infra').status,
    2,
    'an infrastructure case has no rule for a spec'
  );
  assert.equal(
    evals('lesson', '--case', 'no-input').status,
    2,
    'a case with no lesson text is refused'
  );
});

// ---- answer / score / list -----------------------------------------------------
test('answer writes the spec before and after the fix', () => {
  const out = path.join(tmp, 'answer');
  const r = evals('answer', '--case', 'proj-11', '--out', out);
  assert.equal(r.status, 0, `answer must write both files: ${r.err}`);
  const before = fs.readFileSync(
    path.join(out, 'before-functional-spec.md'),
    'utf8'
  );
  const after = fs.readFileSync(
    path.join(out, 'after-functional-spec.md'),
    'utf8'
  );
  assert.ok(
    !before.includes(CRITERION),
    'the spec before the fix lacks the criterion: the question must fail on it'
  );
  assert.ok(
    after.includes(CRITERION),
    'the spec after the fix holds the criterion: the question must pass on it'
  );
  assert.ok(
    /No answer key/.test(
      evals('answer', '--case', 'rounding', '--out', out).out
    ),
    'a case whose fix left the spec alone says the question cannot be calibrated'
  );
});

test('score counts a pass only when the quoted passage is in the document', () => {
  const out = path.join(tmp, 'answer');
  const before = path.join(out, 'before-functional-spec.md');
  const after = path.join(out, 'after-functional-spec.md');
  const verdict = (target, v) =>
    fs.writeFileSync(`${target}.verdict.json`, JSON.stringify(v));

  const ungraded = evals(
    'score',
    '--case',
    'proj-11',
    '--expect',
    'pass',
    after
  );
  assert.equal(
    ungraded.status,
    1,
    'a run with no verdict does not meet an expectation'
  );
  assert.ok(
    /NOT GRADED/.test(ungraded.out),
    'a run with no verdict file is shown as NOT GRADED'
  );

  verdict(before, { pass: false, reason: 'no criterion for an empty name' });
  const failing = evals(
    'score',
    '--case',
    'proj-11',
    '--expect',
    'fail',
    before
  );
  assert.equal(failing.status, 0, 'a failing verdict meets --expect fail');
  assert.ok(
    /Pass rate: 0 of 1/.test(failing.out),
    'score prints the pass rate'
  );

  verdict(after, {
    pass: true,
    quote: 'When the name is empty,\n  the page shows "Hello, guest".',
  });
  const passing = evals(
    'score',
    '--case',
    'proj-11',
    '--expect',
    'pass',
    after
  );
  assert.equal(
    passing.status,
    0,
    'a pass with a quote found in the document (whitespace aside) is counted'
  );
  assert.ok(/\| PASS \|/.test(passing.out), 'the run is shown as PASS');

  verdict(after, {
    pass: true,
    quote: 'The page shows a friendly fallback greeting.',
  });
  const invented = evals(
    'score',
    '--case',
    'proj-11',
    '--expect',
    'pass',
    after
  );
  assert.equal(
    invented.status,
    1,
    'a pass whose quote is not in the document is counted as a fail'
  );
  assert.ok(
    /the quoted passage is not in the document/.test(invented.out),
    'score says why the pass was not counted'
  );
});

test('score reads a tree, refuses a leaked run, and list reports the recorded rates', () => {
  const clean = path.join(trees, 'after-1');
  const leaked = path.join(trees, 'before-1');
  const specText = `# Greeting\n\n- ${CRITERION}\n`;
  for (const [dir, extra] of [
    [clean, ''],
    [leaked, '\nSee the case proj-11.\n'],
  ]) {
    const d = path.join(dir, 'context', 'spec', '005-greeting');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'functional-spec.md'), specText + extra);
    fs.writeFileSync(
      `${dir}.verdict.json`,
      JSON.stringify({ pass: true, quote: CRITERION })
    );
  }
  const g = evals('generated', '--case', 'proj-11', '--dir', clean);
  assert.equal(
    g.status,
    0,
    `generated must find the document the run wrote: ${g.err}`
  );
  assert.ok(
    g.out.includes(path.join('005-greeting', 'functional-spec.md')),
    'generated prints the path of the new functional spec'
  );

  const r = evals(
    'score',
    '--case',
    'proj-11',
    '--record',
    'after',
    clean,
    leaked
  );
  assert.ok(
    /\| after-1 \| PASS \|/.test(r.out),
    'the clean tree is counted as a pass'
  );
  assert.ok(
    /\| before-1 \| LEAK \|/.test(r.out),
    'a run whose output names the fix ticket is a leak, in lower case too, as a case id has it'
  );
  assert.ok(
    /Pass rate: 1 of 1 \(1 not counted\)/.test(r.out),
    'a leaked run is not counted in the rate'
  );
  const results = JSON.parse(
    fs.readFileSync(
      path.join(repo, 'context', 'evals', 'cases', 'proj-11', 'results.json'),
      'utf8'
    )
  );
  assert.deepEqual(
    [results.after.passed, results.after.runs, results.after.notCounted],
    [1, 1, 1],
    '--record writes the rate into results.json next to the case'
  );

  const list = evals('list');
  assert.ok(
    /\| proj-11 \| business \|[^\n]*\| 1 of 1 \|/.test(list.out),
    'list shows the recorded rate of each case'
  );
  assert.ok(
    /closed in every run after the context fix: 1 of 1 scored/.test(list.out),
    'list ends with the count of cases whose gap is closed'
  );

  assert.equal(
    evals('generated', '--case', 'proj-11', '--dir', repo).status,
    2,
    'generated must refuse a directory that setup did not build for the case'
  );
});

// ---- a small second repository -------------------------------------------------
function smallRepo(dir) {
  let d = 0;
  const g = (...args) => {
    const date = `2026-02-${String(d).padStart(2, '0')}T12:00:00+0000`;
    const r = spawnSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=/dev/null',
        ...args,
      ],
      {
        cwd: dir,
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_AUTHOR_DATE: date,
          GIT_COMMITTER_DATE: date,
        },
      }
    );
    assert.equal(r.status, 0, `fixture: git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  const save = (msg) => {
    d++;
    g('add', '-A');
    g('commit', '-q', '-m', msg);
    return g('rev-parse', 'HEAD');
  };
  fs.mkdirSync(dir, { recursive: true });
  g('init', '-q', '-b', 'main');
  put('README.md', '# small\n');
  save('chore: first commit');
  put('context/spec/001-list/functional-spec.md', '# List\n\n- A list.\n');
  put('context/spec/001-list/tasks.md', '- [ ] list\n');
  put('src/list.js', 'export const list = (xs) => xs.slice(1);\n');
  save('feat: list');
  put('src/list.js', 'export const list = (xs) => xs.slice(0);\n');
  put('context/spec/001-list/tasks.md', '- [x] list\n');
  const fix = save('fix: the list keeps its first item');
  return { fix };
}
const evalsIn = (cwd, ...args) => {
  const r = spawnSync('node', [script, ...args], { cwd, encoding: 'utf8' });
  return { status: r.status, out: r.stdout, err: r.stderr };
};

test('an answer key is the spec document a fix amended, not its task list', () => {
  const dir = path.join(tmp, 'small');
  const { fix } = smallRepo(dir);
  const json = path.join(tmp, 'small-candidates.json');
  const r = evalsIn(dir, 'find', '--json', json);
  assert.equal(r.status, 0, r.err);
  const c = JSON.parse(fs.readFileSync(json, 'utf8')).candidates.find(
    (x) => x.fix === fix
  );
  assert.ok(c, 'the fix is a candidate of the list spec');
  assert.deepEqual(
    c.links[0].answer,
    [],
    'a fix that only ticked tasks.md has no answer key: it cannot calibrate a question'
  );
});

test('find stops on a shallow clone instead of finding nothing', () => {
  const dir = path.join(tmp, 'small-src');
  smallRepo(dir);
  const shallow = path.join(tmp, 'small-shallow');
  const c = spawnSync(
    'git',
    ['clone', '-q', '--depth', '1', `file://${dir}`, shallow],
    { encoding: 'utf8' }
  );
  assert.equal(c.status, 0, c.stderr);
  const r = evalsIn(shallow, 'find');
  assert.notEqual(r.status, 0, 'find must fail on a shallow clone');
  assert.match(
    r.err,
    /shallow clone: fetch the full history/,
    'the error says how to get the history a scan needs'
  );
});
