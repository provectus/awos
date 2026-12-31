'use strict';

// Contract tests for the unattended evals orchestrator
// (plugins/evals/scripts/ci.mjs). A synthetic repository holds two fixes that
// amended their specs. A fake `claude` stands in for the model: it proposes a
// business case for one card and a drop for the other, writes a spec with the
// missing criterion only when the tree's lessons file holds the rule, and
// grades a document by looking for that criterion. It refuses to grade a
// document whose path names a side, so every grade proves the grader is
// blind. FAKE_* variables bend one step for a test. The tests check that the
// orchestrator turns that into the files a pull request carries.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const repoRoot = path.join(__dirname, '..');
const ci = path.join(repoRoot, 'plugins', 'evals', 'scripts', 'ci.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'awos-evals-ci-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// ---- the fake model ----------------------------------------------------------
const fakeClaude = path.join(tmp, 'fake-claude.js');
fs.writeFileSync(
  fakeClaude,
  `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const a = process.argv.slice(2);
const prompt = a[a.indexOf('-p') + 1];
// A model run gets no GitHub or Jira token.
if (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || process.env.JIRA_API_TOKEN) process.exit(6);
const reply = (result, usd) =>
  process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result, total_cost_usd: usd }));
if (a.includes('evals:grader')) {
  const doc = prompt.match(/<docPath>(.*)<\\/docPath>/)[1];
  if (/before|after/.test(doc)) process.exit(5);
  // A question that asks for the subject only: every spec passes it.
  if (/greets anybody/.test(prompt)) {
    reply(JSON.stringify({ pass: true, quote: 'The page greets the user by name.', reason: 'it names a greeting' }), 0.01);
    process.exit(0);
  }
  const line = fs.readFileSync(doc, 'utf8').split('\\n').find((l) => /guest/.test(l));
  const v = line
    ? { pass: true, quote: line.replace(/^- /, ''), reason: 'it states the case' }
    : { pass: false, quote: '', reason: 'it is silent' };
  reply('\`\`\`json\\n' + JSON.stringify(v) + '\\n\`\`\`', 0.01);
} else if (prompt.startsWith('/awos:spec')) {
  if (process.env.AWOS_UNATTENDED !== '1') process.exit(3);
  // A run that may schedule a wake-up keeps the job waiting for it.
  const denied = a.slice(a.indexOf('--disallowedTools') + 1);
  if (!a.includes('--disallowedTools') || !denied.includes('ScheduleWakeup') || !denied.includes('CronCreate')) process.exit(7);
  // Nothing the run can see names the ticket of the bug or the side.
  const seen = [
    process.cwd(),
    fs.readFileSync('.git/config', 'utf8'),
    fs.existsSync('context/product/lessons.md') ? fs.readFileSync('context/product/lessons.md', 'utf8') : '',
  ].join(' ');
  if (/proj-11/i.test(seen) || /before-|after-/.test(process.cwd())) process.exit(8);
  const rules = fs.existsSync('context/product/lessons.md') ? fs.readFileSync('context/product/lessons.md', 'utf8') : '';
  const lock = process.env.FAKE_NO_DOC_ONCE;
  // The runs are parallel: only the one that creates the file is the first.
  const first = (file) => {
    try {
      fs.writeFileSync(file, '', { flag: 'wx' });
      return true;
    } catch {
      return false;
    }
  };
  if (lock && /empty value/.test(rules) && first(lock)) {
    reply('Stopped before writing.', 1);
    process.exit(0);
  }
  let body = '# Greeting\\n\\n- The page greets the user by name.\\n';
  if (/empty value/.test(rules)) body += '- When the name is empty, the page greets a guest.\\n';
  // One run without the rule that finds the point on its own.
  const lucky = process.env.FAKE_LUCKY_ONCE;
  if (lucky && !/empty value/.test(rules) && first(lucky)) body += '- When the name is empty, the page greets a guest.\\n';
  const dir = 'context/spec/001-' + (process.env.FAKE_SPEC_DIR || 'greeting');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dir + '/functional-spec.md', body);
  reply('Spec written.', 1);
} else if (/PROJ-11/.test(prompt)) {
  reply(JSON.stringify({
    outcome: process.env.FAKE_OUTCOME || 'business',
    bug: 'An empty name greeted nobody.',
    reason: 'The spec had no criterion for an empty name.',
    question: process.env.FAKE_LOOSE === 'always' || (process.env.FAKE_LOOSE && !/Your first question did not work[^]*greets anybody[^]*said yes on the spec before the fix/.test(prompt))
      ? 'Does the spec say whether the page greets anybody?'
      : 'Does the spec either say what the page shows when the name is empty, or raise it as an open question?',
    lesson: process.env.FAKE_LESSON || 'A text built from user data says what it shows for an empty value.',
  }), 0.1);
} else {
  reply(JSON.stringify({ outcome: 'drop', bug: 'The total skipped rows.', reason: 'The spec stated the behaviour and the code did not do it.', question: '', lesson: '' }), 0.1);
}
`
);
fs.chmodSync(fakeClaude, 0o755);

// ---- the fixture ---------------------------------------------------------------
const SPEC1 = 'context/spec/001-PROJ-10-greeting';
const SPEC2 = 'context/spec/002-PROJ-20-total';
const sha = {};
function buildRepo(dir, { lessons = '' } = {}) {
  let day = 0;
  const git = (...args) => {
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
        cwd: dir,
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_AUTHOR_DATE: date,
          GIT_COMMITTER_DATE: date,
        },
      }
    );
    assert.equal(
      r.status,
      0,
      `fixture: git ${args.join(' ')} failed: ${r.stderr}`
    );
    return r.stdout.trim();
  };
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  const commit = (message) => {
    day++;
    git('add', '-A');
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  fs.mkdirSync(dir, { recursive: true });
  git('init', '-q', '-b', 'main');
  write('README.md', '# project\n');
  write(
    '.awos/commands/spec.md',
    'Read context/product/lessons.md before you draft.\n'
  );
  write(
    '.awos/commands/tech.md',
    'Read context/product/lessons.md before you draft.\n'
  );
  write('src/base.js', 'export const one = 1;\n');
  if (lessons) write('context/product/lessons.md', lessons);
  commit('chore: first commit');
  write(
    `${SPEC1}/functional-spec.md`,
    '# Greeting\n\n- The page greets the user by name.\n'
  );
  write(
    'src/greet.js',
    'export function greet(name) {\n  return "Hello, " + name;\n}\n'
  );
  commit('PROJ-10: feat — greeting');
  write(
    'src/greet.js',
    'export function greet(name) {\n  return "Hello, " + (name || "guest");\n}\n'
  );
  write(
    `${SPEC1}/functional-spec.md`,
    '# Greeting\n\n- The page greets the user by name.\n- When the name is empty, the page shows "Hello, guest".\n'
  );
  sha.fixGreeting = commit('PROJ-11: fix — greet a user with an empty name');
  write(
    `${SPEC2}/functional-spec.md`,
    '# Total\n\n- The report shows the sum of the rows.\n'
  );
  write(
    'src/total.js',
    'export function total(rows) {\n  return rows.slice(1).reduce((a, b) => a + b, 0);\n}\n'
  );
  commit('PROJ-20: feat — total');
  write(
    'src/total.js',
    'export function total(rows) {\n  return rows.reduce((a, b) => a + b, 0);\n}\n'
  );
  write(
    `${SPEC2}/functional-spec.md`,
    '# Total\n\n- The report shows the sum of all the rows.\n'
  );
  sha.fixTotal = commit('PROJ-21: fix — the total counts the first row');
  return dir;
}

function runCi(repo, ...args) {
  return runCiEnv({}, repo, ...args);
}
function runCiEnv(env, repo, ...args) {
  const r = spawnSync(
    'node',
    [ci, '--repo', repo, '--claude', fakeClaude, '--runs', '2', ...args],
    {
      encoding: 'utf8',
      env: { ...process.env, ...env },
    }
  );
  return { status: r.status, out: r.stdout, err: r.stderr };
}
const read = (repo, rel) => fs.readFileSync(path.join(repo, rel), 'utf8');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('ci.mjs proves a rule, drops a non-escape and writes a pull-request body', () => {
  const repo = buildRepo(path.join(tmp, 'full', 'project'));
  const work = path.join(tmp, 'full', 'work');
  const inputs = path.join(tmp, 'full', 'inputs.json');
  fs.writeFileSync(
    inputs,
    JSON.stringify({ 'PROJ-10': 'Greet the user by name on the page.' })
  );
  const r = runCi(repo, '--work', work, '--inputs', inputs);
  assert.equal(r.status, 0, `ci.mjs must finish: ${r.err}`);

  const theCase = readJson(
    path.join(repo, 'context/evals/cases/proj-11/case.json')
  );
  assert.equal(
    theCase.class,
    'business',
    'the proposed class is recorded in case.json'
  );
  assert.equal(
    theCase.input,
    'Greet the user by name on the page.',
    'the request from --inputs is the input of the case'
  );
  const results = readJson(
    path.join(repo, 'context/evals/cases/proj-11/results.json')
  );
  assert.deepEqual(
    [
      results.before.passed,
      results.before.runs,
      results.after.passed,
      results.after.runs,
    ],
    [0, 2, 2, 2],
    'every run without the rule misses the criterion and every run with it states it'
  );
  assert.match(
    read(repo, 'context/product/lessons.md'),
    /- A text built from user data says what it shows for an empty value\. \(case: proj-11\)/,
    'a proven rule is added to the lessons file'
  );
  const dropped = readJson(path.join(repo, 'context/evals/dropped.json'));
  assert.ok(
    dropped.some((d) => d.fix === sha.fixTotal && /^proposed: /.test(d.reason)),
    'a drop proposal is recorded with its reason'
  );
  assert.ok(
    !fs.existsSync(path.join(repo, 'context/evals/state.json')),
    'nothing writes a triage point: the case and drop records are what find reads'
  );

  const report = fs.readFileSync(path.join(work, 'report.md'), 'utf8');
  assert.match(
    report,
    /\| rule added \| 0 of 2 \| 2 of 2 \|/,
    'the report gives the outcome and both rates'
  );
  assert.match(report, /\| dropped \|/, 'the report lists the drop');
  const marker = report.match(/<!-- awos-evals fixes: ([0-9a-f ]+) -->/);
  assert.ok(
    marker &&
      marker[1].split(' ').includes(sha.fixGreeting) &&
      marker[1].split(' ').includes(sha.fixTotal),
    'the report names the fixes it decides, so a closed pull request can reject them'
  );
  const summary = readJson(path.join(work, 'summary.json'));
  assert.equal(
    summary.cost.generation,
    4,
    'the cost of the four spec runs is summed from the envelopes'
  );
  assert.ok(
    Math.abs(summary.cost.grading - 0.06) < 1e-9,
    'two calibration grades and four run grades are counted'
  );
});

test('ci.mjs records a business case without a request and runs nothing for it', () => {
  const repo = buildRepo(path.join(tmp, 'noinput', 'project'));
  const work = path.join(tmp, 'noinput', 'work');
  const r = runCi(repo, '--work', work, '--fix', sha.fixGreeting.slice(0, 10));
  assert.equal(r.status, 0, r.err);
  assert.equal(
    readJson(path.join(repo, 'context/evals/cases/proj-11/case.json')).input,
    '',
    'the case is kept with an empty input'
  );
  assert.ok(
    !fs.existsSync(path.join(work, 'proj-11', 'before-1')),
    'no tree is built for a case without its request'
  );
  assert.match(
    fs.readFileSync(path.join(work, 'report.md'), 'utf8'),
    /needs input/,
    'the report asks for the request'
  );
  assert.ok(
    !fs.existsSync(path.join(repo, 'context/product/lessons.md')),
    'no rule is written without a proof'
  );

  // A person fills the request; --case runs the kept case from there.
  const caseFile = path.join(repo, 'context/evals/cases/proj-11/case.json');
  const theCase = readJson(caseFile);
  fs.writeFileSync(
    caseFile,
    JSON.stringify({ ...theCase, input: 'Greet the user by name.' }, null, 2)
  );
  const again = runCi(
    repo,
    '--work',
    path.join(tmp, 'noinput', 'again'),
    '--case',
    'proj-11'
  );
  assert.equal(again.status, 0, again.err);
  assert.match(
    fs.readFileSync(path.join(tmp, 'noinput', 'again', 'report.md'), 'utf8'),
    /\| rule added \| 0 of 2 \| 2 of 2 \|/,
    '--case proves the rule of a case whose input was filled after the first run'
  );
  assert.match(
    read(repo, 'context/product/lessons.md'),
    /\(case: proj-11\)/,
    'the proven rule reaches the lessons file'
  );
});

test('ci.mjs takes the original request from the inputs file of the project', () => {
  const repo = buildRepo(path.join(tmp, 'inputsfile', 'project'));
  fs.mkdirSync(path.join(repo, 'context/evals'), { recursive: true });
  fs.writeFileSync(
    path.join(repo, 'context/evals/inputs.json'),
    JSON.stringify({ 'PROJ-10': 'Greet the user by name.' })
  );
  const work = path.join(tmp, 'inputsfile', 'work');
  const r = runCiEnv(
    { GH_TOKEN: 'gh-secret', JIRA_API_TOKEN: 'jira-secret' },
    repo,
    '--work',
    work,
    '--fix',
    sha.fixGreeting.slice(0, 10)
  );
  assert.equal(r.status, 0, r.err);
  assert.equal(
    readJson(path.join(repo, 'context/evals/cases/proj-11/case.json')).input,
    'Greet the user by name.',
    'the request keyed by the spec ticket in context/evals/inputs.json becomes the input of the case'
  );
  assert.match(
    read(work, 'report.md'),
    /\| rule added \| 0 of 2 \| 2 of 2 \|/,
    'the case runs in the same job, with no Jira and no --inputs, and no model run sees a GitHub or Jira token'
  );
});

test('ci.mjs runs a case that waited for its request once the request is in the inputs file', () => {
  const repo = buildRepo(path.join(tmp, 'waiting', 'project'));
  const first = runCi(
    repo,
    '--work',
    path.join(tmp, 'waiting', 'first'),
    '--fix',
    sha.fixGreeting.slice(0, 10)
  );
  assert.equal(first.status, 0, first.err);
  assert.match(
    read(path.join(tmp, 'waiting', 'first'), 'report.md'),
    /needs input: no original request found: put it under "proj-11" in context\/evals\/inputs\.json/,
    'the report says where to put the request'
  );

  // A person adds the request; the next scheduled run, with no --case, takes it.
  fs.writeFileSync(
    path.join(repo, 'context/evals/inputs.json'),
    JSON.stringify({ 'proj-11': 'Greet the user by name.' })
  );
  const work = path.join(tmp, 'waiting', 'second');
  const r = runCi(repo, '--work', work, '--max-cases', '1');
  assert.equal(r.status, 0, r.err);
  assert.equal(
    readJson(path.join(repo, 'context/evals/cases/proj-11/case.json')).input,
    'Greet the user by name.',
    'the case keeps the request it was run with'
  );
  assert.match(
    read(work, 'report.md'),
    /\| rule added \| 0 of 2 \| 2 of 2 \|/,
    'the waiting case is proven by the weekly run'
  );

  // Once it has an input, the case is not taken again.
  const third = runCi(repo, '--work', path.join(tmp, 'waiting', 'third'));
  assert.equal(third.status, 0, third.err);
  assert.doesNotMatch(
    read(path.join(tmp, 'waiting', 'third'), 'report.md'),
    /proj-11|Greet the user/,
    'a case that ran with its request is not run again by the weekly job'
  );
});

test('ci.mjs stops before any model call when the installed AWOS reads no lessons file', () => {
  const repo = buildRepo(path.join(tmp, 'oldawos', 'project'));
  fs.writeFileSync(
    path.join(repo, '.awos/commands/tech.md'),
    'An old tech command.\n'
  );
  const work = path.join(tmp, 'oldawos', 'work');
  const r = runCi(repo, '--work', work);
  assert.equal(r.status, 2, 'an old AWOS stops the job');
  assert.match(
    r.err,
    /\.awos\/commands\/tech\.md read no lessons file/,
    'the error names the outdated command'
  );
  assert.ok(
    !fs.existsSync(path.join(repo, 'context/evals')) &&
      !fs.existsSync(path.join(work, 'cards')),
    'no card is read and no case is written, so the candidates stay new for the run after the update'
  );
});

test('ci.mjs reports a project with no spec and ends without an error', () => {
  const repo = buildRepo(path.join(tmp, 'nospecs', 'project'));
  const git = (...args) =>
    spawnSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: repo, encoding: 'utf8' }
    );
  git('rm', '-rq', 'context/spec');
  git('commit', '-qm', 'remove the specs');
  const work = path.join(tmp, 'nospecs', 'work');
  const r = runCi(repo, '--work', work);
  assert.equal(
    r.status,
    0,
    `a project with no spec is a result, not a failure: ${r.err}`
  );
  assert.match(
    read(work, 'report.md'),
    /nothing to evaluate[\s\S]*no context\/spec\/ directory on main/,
    'the report says there is no spec on the default branch'
  );
  assert.ok(
    !fs.existsSync(path.join(work, 'cards')) &&
      !fs.existsSync(path.join(repo, 'context/evals')),
    'no card is read and nothing is written to the project'
  );
});

const greetingInputs = (dir) => {
  const f = path.join(dir, 'inputs.json');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    f,
    JSON.stringify({ 'PROJ-10': 'Greet the user by name on the page.' })
  );
  return f;
};

test('ci.mjs gives both sides the same lessons file but for the rule', () => {
  // The base commit already holds a rule that closes the gap. Before trees
  // that kept it would pass, and the case would end "no rule needed".
  const dir = path.join(tmp, 'oldrules');
  const repo = buildRepo(path.join(dir, 'project'), {
    lessons:
      '# Lessons\n\n## Functional spec\n\n- A value shown to a user has a case for an empty value. (case: old)\n\n## Technical spec\n',
  });
  const work = path.join(dir, 'work');
  const r = runCi(
    repo,
    '--work',
    work,
    '--inputs',
    greetingInputs(dir),
    '--fix',
    sha.fixGreeting
  );
  assert.equal(r.status, 0, r.err);
  assert.match(
    fs.readFileSync(path.join(work, 'report.md'), 'utf8'),
    /\| rule added \| 0 of 2 \| 2 of 2 \|/,
    'the before trees lose the rules of the base commit, so only this rule is measured'
  );
  const lessonsOf = (tree) =>
    fs.readFileSync(
      path.join(work, 'proj-11', tree, 'context/product/lessons.md'),
      'utf8'
    );
  assert.ok(
    !/^- /m.test(lessonsOf('before-1')),
    'a before tree has a lessons file with no rule'
  );
  assert.deepEqual(
    lessonsOf('after-1')
      .split('\n')
      .filter((l) => /^- /.test(l)),
    ['- A text built from user data says what it shows for an empty value.'],
    'an after tree has the rule of this case alone, without the tag that names the ticket'
  );
});

test('ci.mjs adds no rule when a run was not counted', () => {
  const dir = path.join(tmp, 'uncounted');
  const repo = buildRepo(path.join(dir, 'project'));
  const work = path.join(dir, 'work');
  const r = runCiEnv(
    { FAKE_NO_DOC_ONCE: path.join(dir, 'lock') },
    repo,
    '--work',
    work,
    '--inputs',
    greetingInputs(dir),
    '--fix',
    sha.fixGreeting
  );
  assert.equal(r.status, 0, r.err);
  assert.match(
    fs.readFileSync(path.join(work, 'report.md'), 'utf8'),
    /not proven: 1 of 4 runs were not counted/,
    'one after run with no document leaves the rule unproven, though every counted run passed'
  );
  assert.ok(
    !fs.existsSync(path.join(repo, 'context/product/lessons.md')),
    'no rule is written'
  );
});

test('ci.mjs ends a failing case as not run and still writes the report', () => {
  const dir = path.join(tmp, 'failing');
  const repo = buildRepo(path.join(dir, 'project'));
  const work = path.join(dir, 'work');
  const r = runCiEnv(
    { FAKE_LESSON: 'An empty name greets a guest, as PROJ-11 showed.' },
    repo,
    '--work',
    work,
    '--inputs',
    greetingInputs(dir)
  );
  assert.equal(r.status, 0, `one failed case must not end the job: ${r.err}`);
  const report = fs.readFileSync(path.join(work, 'report.md'), 'utf8');
  assert.match(
    report,
    /\| not run: evals lesson failed[^|]*names PROJ-11/,
    'the failed step and its error are in the row of the case'
  );
  assert.match(report, /\| dropped \|/, 'the next candidate is still read');
});

test('ci.mjs records a fix that keep refuses, and gives a second fix of a ticket its own case', () => {
  const dir = path.join(tmp, 'queue');
  const repo = buildRepo(path.join(dir, 'project'));
  // A proposal keep refuses: a technical case on a spec with no technical spec.
  const refused = runCiEnv(
    { FAKE_OUTCOME: 'technical' },
    repo,
    '--work',
    path.join(dir, 'w1'),
    '--fix',
    sha.fixGreeting
  );
  assert.equal(refused.status, 0, refused.err);
  const dropped = JSON.parse(read(repo, 'context/evals/dropped.json')).find(
    (d) => d.fix === sha.fixGreeting
  );
  assert.match(
    dropped?.reason || '',
    /^not kept: .*technical-considerations\.md/,
    'the refusal is recorded, so the candidate is not proposed and paid for again'
  );

  // Two fixes named after the same ticket.
  const repo2 = buildRepo(path.join(dir, 'project2'));
  fs.mkdirSync(path.join(repo2, 'context/evals/cases/proj-11'), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(repo2, 'context/evals/cases/proj-11/case.json'),
    JSON.stringify({ id: 'proj-11', fix: '0'.repeat(40), class: 'business' })
  );
  const r = runCi(
    repo2,
    '--work',
    path.join(dir, 'w2'),
    '--inputs',
    greetingInputs(dir),
    '--fix',
    sha.fixGreeting
  );
  assert.equal(r.status, 0, r.err);
  const id = `proj-11-${sha.fixGreeting.slice(0, 7)}`;
  assert.ok(
    fs.existsSync(path.join(repo2, `context/evals/cases/${id}/case.json`)),
    'the second case gets the id of its ticket and its short sha'
  );
});

test('ci.mjs skips the fixes of a closed evals pull request and writes nothing for them', () => {
  const dir = path.join(tmp, 'rejected');
  const repo = buildRepo(path.join(dir, 'project'));
  const list = path.join(dir, 'rejected.txt');
  fs.writeFileSync(list, `${sha.fixGreeting}\n${sha.fixTotal}\n`);
  const work = path.join(dir, 'work');
  const r = runCi(repo, '--work', work, '--rejected', list);
  assert.equal(r.status, 0, r.err);
  assert.ok(
    !fs.existsSync(path.join(repo, 'context/evals')),
    'a rejection writes nothing to the project, so the job opens no pull request for it'
  );
  assert.ok(
    !fs.existsSync(path.join(work, 'cards')),
    'no card is read for a rejected fix'
  );
  assert.match(
    read(work, 'report.md'),
    /2 fixes were skipped: a closed evals pull request rejected them\./,
    'the report says how many fixes the closed pull requests rejected'
  );
  assert.match(
    read(work, 'report.md'),
    /<!-- awos-evals fixes: {2}-->/,
    'the rejected fixes are not in the marker of this run'
  );
});

test('ci.mjs takes the request from Jira and calibrates in propose-only mode', async () => {
  const repo = buildRepo(path.join(tmp, 'jira', 'project'));
  const work = path.join(tmp, 'jira', 'work');
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push(req.url);
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        fields: {
          summary: 'Greeting',
          description: {
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'Greet the user by name.' }],
              },
              {
                type: 'bulletList',
                content: [
                  {
                    type: 'listItem',
                    content: [
                      {
                        type: 'paragraph',
                        content: [
                          { type: 'text', text: 'Shown on the home page' },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      })
    );
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const env = {
    ...process.env,
    JIRA_BASE_URL: `http://127.0.0.1:${server.address().port}`,
    JIRA_EMAIL: 'bot@example.com',
    JIRA_API_TOKEN: 't',
  };
  const r = await new Promise((ok) => {
    const child = spawn(
      'node',
      [
        ci,
        '--repo',
        repo,
        '--claude',
        fakeClaude,
        '--work',
        work,
        '--fix',
        sha.fixGreeting,
        '--propose-only',
      ],
      { env }
    );
    let err = '';
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (status) => ok({ status, err }));
  });
  server.close();
  assert.equal(r.status, 0, r.err);
  assert.ok(
    asked.some((u) => u.startsWith('/rest/api/3/issue/PROJ-10?')),
    'the ticket of the spec itself is read, not the ticket of the fix'
  );
  assert.equal(
    readJson(path.join(repo, 'context/evals/cases/proj-11/case.json')).input,
    'Greeting\n\nGreet the user by name.\n\n- Shown on the home page',
    'the summary and the description become the input'
  );
  assert.match(
    fs.readFileSync(path.join(work, 'report.md'), 'utf8'),
    /calibrated: propose-only/,
    'the question is calibrated and no spec is generated'
  );
  assert.ok(
    !fs.existsSync(path.join(work, 'proj-11', 'before-1')),
    'propose-only builds no tree'
  );
});

const looseRun = (name, loose) => {
  const dir = path.join(tmp, name);
  const repo = buildRepo(path.join(dir, 'project'));
  const work = path.join(dir, 'work');
  const r = runCiEnv(
    { FAKE_LOOSE: loose },
    repo,
    '--work',
    work,
    '--inputs',
    greetingInputs(dir),
    '--fix',
    sha.fixGreeting
  );
  assert.equal(r.status, 0, r.err);
  return { repo, work, report: read(work, 'report.md') };
};

test('ci.mjs asks for another question when the first one does not calibrate', () => {
  const { repo, report } = looseRun('loose-once', 'once');
  assert.match(
    report,
    /\| rule added \| 0 of 2 \| 2 of 2 \|/,
    'the second question, written with the first one and its failure in the prompt, lets the case run'
  );
  assert.match(
    readJson(path.join(repo, 'context/evals/cases/proj-11/case.json')).question,
    /when the name is empty/,
    'the case keeps the question it was run with'
  );
});

test('ci.mjs stops after a second question that does not calibrate', () => {
  const { work, report } = looseRun('loose-always', 'always');
  assert.match(
    report,
    /question not calibrated: the spec before the fix already answers yes/,
    'the report says why the case did not run'
  );
  assert.ok(
    !fs.existsSync(path.join(work, 'trees')),
    'no spec run is paid for without a question that works'
  );
  assert.ok(
    fs.existsSync(path.join(work, 'cards')) &&
      fs.readdirSync(path.join(work, 'cards')).filter((f) => /\.json$/.test(f))
        .length === 2,
    'the card is read twice at most'
  );
});

test('ci.mjs leaves a rule to a person when a run without it covers the point too', () => {
  const run = (name, env) => {
    const dir = path.join(tmp, name);
    const repo = buildRepo(path.join(dir, 'project'));
    const r = runCiEnv(
      { FAKE_LUCKY_ONCE: path.join(dir, 'lucky'), ...env(dir) },
      repo,
      '--work',
      path.join(dir, 'work'),
      '--inputs',
      greetingInputs(dir),
      '--fix',
      sha.fixGreeting
    );
    assert.equal(r.status, 0, r.err);
    assert.ok(
      !fs.existsSync(path.join(repo, 'context/product/lessons.md')),
      'a rule that is not proven is never written by the job'
    );
    return read(path.join(dir, 'work'), 'report.md');
  };
  assert.match(
    run('mixed', () => ({})),
    /\| may help, a person decides: without the rule the spec covers it in 1 of 2 runs, with it in 2 of 2 \|/,
    'a mixed result is not reported as "no rule needed"'
  );
  assert.match(
    run('mixed-uncounted', (dir) => ({
      FAKE_NO_DOC_ONCE: path.join(dir, 'lock'),
    })),
    /\| may help, a person decides: without the rule the spec covers it in 1 of 2 runs, with it in 1 of 1; 1 of 4 runs were not counted/,
    'a mixed result with an uncounted run says both'
  );
});

test('ci.mjs does not count a run that names the ticket in a directory, and refuses a work directory that names it', () => {
  const dir = path.join(tmp, 'ticketdir');
  const repo = buildRepo(path.join(dir, 'project'));
  const args = ['--inputs', greetingInputs(dir), '--fix', sha.fixGreeting];
  const work = path.join(dir, 'work');
  const r = runCiEnv(
    { FAKE_SPEC_DIR: 'PROJ-11-greeting' },
    repo,
    '--work',
    work,
    ...args
  );
  assert.equal(r.status, 0, r.err);
  assert.match(
    read(path.join(work, 'proj-11'), 'score.md'),
    /LEAK \| the path context\/spec\/001-PROJ-11-greeting\/functional-spec\.md names PROJ-11/,
    'a ticket in the name of the spec directory is a leak'
  );

  const repo2 = buildRepo(path.join(dir, 'project2'));
  const named = path.join(dir, 'run-proj-11');
  const r2 = runCi(repo2, '--work', named, ...args);
  assert.equal(r2.status, 0, r2.err);
  assert.match(
    read(named, 'report.md'),
    /not run: the work directory [^|]*names PROJ-11/,
    'a run would read the ticket in its own path'
  );
});
