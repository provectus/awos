#!/usr/bin/env node
// Unattended evals (plugins/evals): triage and the proof, done by a scheduled
// job that ends in a pull request. A model
// proposes each card, and the proof decides the rule: the spec is generated
// again without the rule and with it, and a blind grader answers the case's
// question. A person accepts or rejects the result by merging or closing the
// pull request, so nothing here is final.
//
// The deterministic steps are the verbs of evals.mjs, run as a child process.
// The model steps are `claude -p` calls: the card (ci-propose.md), the spec
// runs in their trees, and the evals:grader agent. No dependencies.

import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EVALS = path.join(HERE, 'evals.mjs');
const PLUGIN_DIR = path.dirname(HERE);
const PROPOSE = path.join(HERE, 'ci-propose.md');

const USAGE = `Usage: ci.mjs [options]

  --repo <path>          the project (default: current directory)
  --work <dir>           trees, logs and the report (default: ../<repo>-evals/ci-<time>)
  --max-cases <n>        new candidates to take in this run (default 2)
  --fix <sha>            take this candidate (repeatable)
  --case <id>            run a kept case again, e.g. after its input was filled (repeatable)
  --runs <n>             runs per side (default 3)
  --model <id>           the model of every spec run (default claude-sonnet-5-5)
  --judge-model <id>     the model that reads cards and grades (default claude-opus-5-5)
  --inputs <file.json>   more original requests, same shape as context/evals/inputs.json:
                         {"<case id, fix sha, ticket key or spec dir>": "text"}
  --rejected <file>      fix shas (one per line) whose proposal a person closed: skipped
  --propose-only         read cards and calibrate; generate no spec
  --parallel <n>         claude processes at once (default: 2 x runs)
  --run-timeout <min>    a spec run is stopped after this (default 90)
  --claude <bin>         the claude CLI (default: $CLAUDE_BIN or claude)
  --branch <name>, --key-pattern <regex>   passed to evals.mjs

A business case needs the original request. It comes from the project's
context/evals/inputs.json, from --inputs, or from Jira when JIRA_BASE_URL and
JIRA_API_TOKEN (and JIRA_EMAIL for basic auth) are set. Without one the case is
recorded with an empty input; a later run takes it once its request is in
context/evals/inputs.json, keyed by the case id, the spec directory, a ticket
key or the fix sha.
Writes <work>/report.md (a pull-request body) and <work>/summary.json.`;

const BOOL = new Set(['propose-only', 'force', 'help']);
const MULTI = new Set(['fix', 'case']);
function parseArgs(argv) {
  const o = { _: [] };
  for (const m of MULTI) o[m] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      o._.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const k = eq === -1 ? a.slice(2) : a.slice(2, eq);
    if (BOOL.has(k)) {
      o[k] = true;
      continue;
    }
    const v = eq === -1 ? argv[++i] : a.slice(eq + 1);
    if (v === undefined) die(`--${k} needs a value`);
    if (MULTI.has(k)) o[k].push(v);
    else o[k] = v;
  }
  return o;
}
function die(msg) {
  process.stderr.write(`ci.mjs: ${msg}\n`);
  process.exit(2);
}
const say = (msg) => process.stderr.write(`${msg}\n`);
const readJson = (file, dflt) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return dflt;
  }
};
const short = (sha) => String(sha || '').slice(0, 10);
const num = (v, d) => (v === undefined ? d : Number(v));

const o = parseArgs(process.argv.slice(2));
if (o.help) {
  process.stdout.write(USAGE + '\n');
  process.exit(0);
}
const repo = fs.realpathSync(path.resolve(o.repo || '.'));
const MAX = num(o['max-cases'], 2);
const RUNS = num(o.runs, 3);
const MODEL = o.model || 'claude-sonnet-5-5';
const JUDGE = o['judge-model'] || 'claude-opus-5-5';
const PARALLEL = num(o.parallel, 2 * RUNS);
const TIMEOUT_MS = num(o['run-timeout'], 90) * 60 * 1000;
const CLAUDE = o.claude || process.env.CLAUDE_BIN || 'claude';
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const work = path.resolve(
  o.work ||
    path.join(path.dirname(repo), `${path.basename(repo)}-evals`, `ci-${stamp}`)
);
if (work === repo || work.startsWith(repo + path.sep))
  die(`--work must be outside the repository: ${work}`);
fs.mkdirSync(work, { recursive: true });
const keyRe = new RegExp(
  o['key-pattern'] || '\\b[A-Z][A-Z0-9]{1,9}-\\d+\\b',
  'g'
);
const keysIn = (s) => [...new Set(String(s || '').match(keyRe) || [])];
const passOn = [
  '--repo',
  repo,
  ...(o.branch ? ['--branch', o.branch] : []),
  ...(o['key-pattern'] ? ['--key-pattern', o['key-pattern']] : []),
];

// ---- evals.mjs and git --------------------------------------------------------
// A failed verb throws: the case it belongs to ends as "not run" with the
// error, and the job goes on to the next case and still writes its report.
function evals(args, { allowFail = false } = {}) {
  const r = spawnSync(process.execPath, [EVALS, ...args, ...passOn], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (r.status !== 0 && !allowFail)
    throw new Error(
      `evals ${args[0]} failed (${r.status}): ${(r.stderr || r.stdout).trim()}`
    );
  return { status: r.status, out: r.stdout || '', err: r.stderr || '' };
}
function git(args, cwd = repo) {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  return r.status === 0 ? r.stdout : null;
}

// ---- claude -p ------------------------------------------------------------------
const cost = { triage: 0, generation: 0, grading: 0 };
// One `claude -p` call. Its JSON envelope goes to <out>, stderr to <out>.err.
function claude(args, { cwd, env, out, timeoutMs, bucket }) {
  return new Promise((resolve) => {
    const fdOut = fs.openSync(out, 'w');
    const fdErr = fs.openSync(`${out}.err`, 'w');
    // A model run needs its own key and nothing else: the tokens of GitHub
    // and Jira stay with this script.
    const childEnv = { ...process.env, ...env };
    for (const k of ['GH_TOKEN', 'GITHUB_TOKEN', 'JIRA_API_TOKEN'])
      delete childEnv[k];
    const child = spawn(CLAUDE, [...args, '--output-format', 'json'], {
      cwd,
      env: childEnv,
      stdio: ['ignore', fdOut, fdErr],
    });
    let timedOut = false;
    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill('SIGTERM');
        }, timeoutMs)
      : null;
    let finished = false;
    // A spawn failure can emit both "error" and "close": settle once.
    const done = (code) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      fs.closeSync(fdOut);
      fs.closeSync(fdErr);
      let env = readJson(out, null);
      if (Array.isArray(env))
        env = env.find((e) => e?.type === 'result') || null;
      const usd = Number(env?.total_cost_usd) || 0;
      cost[bucket] += usd;
      resolve({
        code,
        timedOut,
        text: typeof env?.result === 'string' ? env.result : '',
        error: Boolean(env?.is_error) || code !== 0,
      });
    };
    child.on('error', () => done(127));
    child.on('close', done);
  });
}
// The one JSON object in a model's reply, fenced or not.
function jsonIn(text) {
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a === -1 || b <= a) return null;
  try {
    return JSON.parse(text.slice(a, b + 1));
  } catch {
    return null;
  }
}
async function pool(items, limit, fn) {
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker)
  );
  return results;
}

// ---- the original request of a business case -------------------------------------
// The project keeps its original requests in context/evals/inputs.json, so a
// scheduled job finds them; --inputs adds to them and wins on the same key.
const INPUTS_FILE = 'context/evals/inputs.json';
function readInputs(file, label) {
  if (!fs.existsSync(file)) return [];
  const v = readJson(file, null);
  if (!v || typeof v !== 'object' || Array.isArray(v))
    die(`${file} is not a JSON object`);
  return Object.entries(v)
    .filter(([, text]) => String(text || '').trim())
    .map(([k, text]) => ({ k, text: String(text), from: `${label} (${k})` }));
}
if (o.inputs && !fs.existsSync(path.resolve(o.inputs)))
  die(`${o.inputs} does not exist`);
const inputs = [
  ...(o.inputs ? readInputs(path.resolve(o.inputs), '--inputs') : []),
  ...readInputs(path.join(repo, INPUTS_FILE), INPUTS_FILE),
];
// The first request whose key names the fix, the spec, its ticket or the case.
function inputFor({ fix, spec, specKey, keys = [], id }) {
  return (
    inputs.find(
      ({ k }) =>
        (k.length >= 7 && fix && fix.startsWith(k)) ||
        k === spec ||
        (specKey && k === specKey) ||
        (id && k === id) ||
        keys.includes(k)
    ) || null
  );
}
function adfText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text || '';
  if (node.type === 'hardBreak') return '\n';
  const inner = (node.content || []).map(adfText).join('');
  if (node.type === 'listItem') return `- ${inner.trim()}\n`;
  if (['bulletList', 'orderedList'].includes(node.type)) return `${inner}\n`;
  if (['paragraph', 'heading', 'blockquote', 'codeBlock'].includes(node.type))
    return `${inner}\n\n`;
  return inner;
}
async function jiraInput(key) {
  const base = process.env.JIRA_BASE_URL;
  const token = process.env.JIRA_API_TOKEN;
  if (!base || !token || !key) return null;
  const user = process.env.JIRA_EMAIL;
  const auth = user
    ? `Basic ${Buffer.from(`${user}:${token}`).toString('base64')}`
    : `Bearer ${token}`;
  try {
    const res = await fetch(
      `${base.replace(/\/$/, '')}/rest/api/3/issue/${encodeURIComponent(key)}?fields=summary,description`,
      { headers: { Accept: 'application/json', Authorization: auth } }
    );
    if (!res.ok) return null;
    const f = (await res.json()).fields || {};
    // The description only: a comment is a clarification that came later.
    const text = `${f.summary || ''}\n\n${adfText(f.description)}`;
    return text.replace(/\n{3,}/g, '\n\n').trim() || null;
  } catch {
    return null;
  }
}
async function requestFor(c, link, specBefore) {
  const specKey =
    keysIn(link.spec)[0] ||
    keysIn(specBefore.split('\n').slice(0, 30).join('\n'))[0];
  const given = inputFor({
    fix: c.fix,
    spec: link.spec,
    specKey,
    keys: c.keys || [],
  });
  if (given) return { text: given.text, from: given.from };
  const jira = await jiraInput(specKey);
  return jira ? { text: jira, from: `Jira ${specKey}` } : null;
}

// ---- one case ---------------------------------------------------------------------
// With `retry` (the question that failed and why), the card is read again for
// a better question.
async function propose(c, link, retry = null) {
  const card = evals(['card', c.fix]).out;
  const docs = [];
  let functionalBefore = '';
  for (const name of ['functional-spec.md', 'technical-considerations.md']) {
    const text = git(['show', `${c.fix}^1:context/spec/${link.spec}/${name}`]);
    if (text === null) continue;
    if (name === 'functional-spec.md') functionalBefore = text;
    docs.push(
      `### ${name}\n\n\`\`\`\`markdown\n${text.slice(0, 80000)}\n\`\`\`\``
    );
  }
  const prompt = fs
    .readFileSync(PROPOSE, 'utf8')
    .replace('{{CARD}}', () => card)
    .replace(
      '{{SPECS}}',
      () =>
        docs.join('\n\n') ||
        'The spec directory had no document before the fix.'
    )
    .replace('{{RETRY}}', () =>
      retry
        ? [
            '## Your first question did not work',
            '',
            `The question was: ${retry.question}`,
            '',
            `It was tried on the spec before the fix, which must get a no, and on the spec after it, which must get a yes. ${retry.why}`,
            '',
            'Write a question that the spec before the fix fails and the spec after it passes. Keep the outcome and the lesson.',
          ].join('\n')
        : ''
    );
  const dir = path.join(work, 'cards');
  fs.mkdirSync(dir, { recursive: true });
  for (let attempt = 1; attempt <= 2; attempt++) {
    const r = await claude(
      ['-p', prompt, '--model', JUDGE, '--tools', '', '--strict-mcp-config'],
      {
        cwd: work,
        out: path.join(
          dir,
          `${short(c.fix)}.${retry ? 'retry-' : ''}${attempt}.json`
        ),
        bucket: 'triage',
      }
    );
    const p = jsonIn(r.text);
    const ok =
      p &&
      ['business', 'technical', 'infrastructure', 'drop'].includes(p.outcome) &&
      (!['business', 'technical'].includes(p.outcome) ||
        (String(p.question || '').trim() && String(p.lesson || '').trim()));
    if (ok) return { ...p, functionalBefore };
  }
  return null;
}

// The grader is blind: it reads a copy under a random directory, so no part
// of the path (a tree named after its side, a calibration file named
// "before-…") tells it which answer is expected.
function blindCopy(doc) {
  const name = path.basename(doc).replace(/^(before|after)-/, '');
  const dir = path.join(work, 'blind', crypto.randomBytes(6).toString('hex'));
  fs.mkdirSync(dir, { recursive: true });
  const copy = path.join(dir, name);
  fs.copyFileSync(doc, copy);
  return copy;
}
async function grade(original, question, verdictFile) {
  const doc = blindCopy(original);
  const prompt = `<docPath>${doc}</docPath>\n<question>${question}</question>`;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const r = await claude(
      [
        '-p',
        prompt,
        '--plugin-dir',
        PLUGIN_DIR,
        '--agent',
        'evals:grader',
        '--tools',
        'Read',
        '--allowedTools',
        'Read',
        '--strict-mcp-config',
        '--model',
        JUDGE,
      ],
      { cwd: work, out: `${verdictFile}.raw`, bucket: 'grading' }
    );
    const v = jsonIn(r.text);
    if (v && typeof v.pass === 'boolean') {
      fs.writeFileSync(verdictFile, JSON.stringify(v) + '\n');
      return v;
    }
  }
  return null;
}
const rate = (out) => {
  const m = out.match(/Pass rate: (\d+) of (\d+)/);
  return m
    ? { passed: Number(m[1]), runs: Number(m[2]) }
    : { passed: 0, runs: 0 };
};

// The lessons file of each side: the before trees get it with no rule, the
// after trees with this case's rule alone. The base commit's own rules are
// replaced on both sides, so the rule is the only difference between them.
function lessonsFiles(id) {
  const file = path.join(repo, 'context', 'product', 'lessons.md');
  const had = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  try {
    evals(['lesson', '--case', id]);
    const tag = `(case: ${id})`;
    const rows = fs.readFileSync(file, 'utf8').split('\n');
    const isRule = (l) => /^\s*- /.test(l);
    // The tag names the ticket, so the tree gets the rule without it.
    return {
      before: rows.filter((l) => !isRule(l)).join('\n'),
      after: rows
        .filter((l) => !isRule(l) || l.includes(tag))
        .map((l) => (isRule(l) ? l.replace(tag, '').trimEnd() : l))
        .join('\n'),
    };
  } finally {
    if (had === null) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, had);
  }
}
const treeGit = [
  '-c',
  'user.name=evals',
  '-c',
  'user.email=evals@localhost',
  '-c',
  'commit.gpgsign=false',
];

// The grader's answers on the spec before and after the fix. Returns why the
// question does not work, or null when it does.
async function calibrate(id, question, before, after) {
  const verdict = (doc) => `${doc}.verdict.json`;
  for (const doc of [before, after]) fs.rmSync(verdict(doc), { force: true });
  await Promise.all(
    [before, after].map((doc) => grade(doc, question, verdict(doc)))
  );
  if (![before, after].every((doc) => fs.existsSync(verdict(doc))))
    throw new Error('the grader gave no answer on the spec of the fix');
  const meets = (doc, expect) =>
    evals(['score', '--case', id, '--expect', expect, doc], {
      allowFail: true,
    }).status === 0;
  const said = (doc) => {
    const v = readJson(verdict(doc), {});
    return [v.quote && `It quoted: "${v.quote}".`, v.reason]
      .filter(Boolean)
      .join(' ');
  };
  if (!meets(before, 'fail'))
    return {
      note: 'the spec before the fix already answers yes: the question is too loose',
      why: `The grader said yes on the spec before the fix. ${said(before)}`,
    };
  if (!meets(after, 'pass'))
    return {
      note: 'the spec after the fix answers no: the question asks for more than the fix wrote',
      why: `The grader said no on the spec after the fix. ${said(after)}`,
    };
  return null;
}

async function runCase(row, link) {
  const id = row.id;
  const caseFile = path.join(
    repo,
    'context',
    'evals',
    'cases',
    id,
    'case.json'
  );
  const theCase = readJson(caseFile, {});
  // The trees are under the work directory, so a run sees its path.
  const named = (theCase.scrub || []).find((k) =>
    work.toLowerCase().includes(k.toLowerCase())
  );
  if (named)
    throw new Error(
      `the work directory ${work} names ${named}, and a run would see it: use another --work`
    );
  const dir = path.join(work, id);
  fs.mkdirSync(dir, { recursive: true });

  // Calibrate: the question must fail on the spec before the fix and pass on it after.
  const ans = evals([
    'answer',
    '--case',
    id,
    '--out',
    path.join(dir, 'calibrate'),
  ]).out;
  const before = (ans.match(/^Before the fix[^:]*: (.+)$/m) || [])[1];
  const after = (ans.match(/^After the fix[^:]*: (.+)$/m) || [])[1];
  if (!before || !after) {
    row.outcome = 'not run';
    row.note =
      'no answer key for this document: the question cannot be calibrated';
    return;
  }
  let bad = await calibrate(id, theCase.question, before, after);
  let tries = 'one try';
  if (bad) {
    // One more try: the model sees its question and what the grader answered.
    say(`  ${id}: ${bad.note}; asking for another question`);
    const again = await propose({ fix: theCase.fix }, link, {
      question: theCase.question,
      why: bad.why,
    });
    const question = String(again?.question || '').trim();
    const names = (theCase.scrub || []).some((k) =>
      question.toLowerCase().includes(k.toLowerCase())
    );
    if (question && !names && question !== theCase.question) {
      theCase.question = question;
      row.question = question;
      fs.writeFileSync(caseFile, JSON.stringify(theCase, null, 2) + '\n');
      bad = await calibrate(id, question, before, after);
      tries = 'two tries';
    }
  }
  if (bad) {
    row.outcome = 'question not calibrated';
    row.note = `${bad.note} (${tries})`;
    return;
  }
  if (o['propose-only']) {
    row.outcome = 'calibrated';
    row.note = 'propose-only: no spec was generated';
    return;
  }

  // The trees: the same base, the same AWOS, and only the rule between them.
  const lessons = lessonsFiles(id);
  const trees = [];
  for (const mode of ['before', 'after'])
    for (let n = 1; n <= RUNS; n++) {
      // The run works in a directory with a random name: its path names
      // neither the ticket nor the side. The link next to the logs says
      // which tree is which run.
      const cwd = path.join(
        work,
        'trees',
        crypto.randomBytes(6).toString('hex')
      );
      const tree = path.join(dir, `${mode}-${n}`);
      const out = evals(['setup', '--case', id, '--dir', cwd]).out;
      fs.symlinkSync(cwd, tree, 'junction');
      const promptFile = (out.match(/^Prompt: (.+)$/m) || [])[1];
      const runLine = (out.match(/^Run: (.+)$/m) || [])[1] || '';
      const flags =
        (runLine.split('--strict-mcp-config')[1] || '')
          .match(/'[^']*'|\S+/g)
          ?.map((t) => t.replace(/^'(.*)'$/, '$1')) || [];
      const file = path.join(cwd, 'context', 'product', 'lessons.md');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, lessons[mode]);
      git([...treeGit, 'add', '-A'], cwd);
      git(
        [...treeGit, 'commit', '-q', '--amend', '--no-edit', '--no-verify'],
        cwd
      );
      trees.push({
        mode,
        cwd,
        tree,
        prompt: fs.readFileSync(promptFile, 'utf8').trim(),
        flags,
      });
    }
  say(`  ${id}: ${trees.length} spec runs on ${MODEL}`);
  await pool(trees, PARALLEL, (t) =>
    claude(
      ['-p', t.prompt, '--strict-mcp-config', ...t.flags, '--model', MODEL],
      {
        cwd: t.cwd,
        env: { AWOS_UNATTENDED: '1' },
        out: `${t.tree}.log`,
        timeoutMs: TIMEOUT_MS,
        bucket: 'generation',
      }
    )
  );
  await pool(trees, PARALLEL, async (t) => {
    const g = evals(['generated', '--case', id, '--dir', t.tree], {
      allowFail: true,
    });
    const doc = (g.out.match(/^Document: (.+)$/m) || [])[1];
    if (g.status !== 0 || !doc || /^LEAK:/m.test(g.out)) return;
    await grade(doc, theCase.question, `${t.tree}.verdict.json`);
  });
  const pick = (mode) =>
    trees.filter((t) => t.mode === mode).map((t) => t.tree);
  const sb = evals(
    [
      'score',
      '--case',
      id,
      '--expect',
      'fail',
      '--record',
      'before',
      ...pick('before'),
    ],
    { allowFail: true }
  );
  const sa = evals(
    [
      'score',
      '--case',
      id,
      '--expect',
      'pass',
      '--record',
      'after',
      ...pick('after'),
    ],
    { allowFail: true }
  );
  fs.writeFileSync(path.join(dir, 'score.md'), `${sb.out}\n${sa.out}`);
  row.before = rate(sb.out);
  row.after = rate(sa.out);
  // A run with no document, a leak or no grade is not counted. The proof
  // needs every run on both sides: a rule proven on one counted run per side
  // is not proven.
  const missing = 2 * RUNS - row.before.runs - row.after.runs;
  if (
    !missing &&
    row.before.passed === 0 &&
    row.after.passed === row.after.runs
  ) {
    evals(['lesson', '--case', id]);
    row.outcome = 'rule added';
    return;
  }
  const sides = `without the rule the spec covers it in ${row.before.passed} of ${row.before.runs} runs, with it in ${row.after.passed} of ${row.after.runs}`;
  const uncounted = missing
    ? `${missing} of ${2 * RUNS} runs were not counted (no document, a leak or no grade): see score.md and the logs`
    : '';
  if (row.before.runs && row.before.passed === row.before.runs) {
    row.outcome = 'no rule needed';
    row.note = `the spec covers it without the rule in ${row.before.passed} of ${row.before.runs} runs`;
  } else if (
    row.before.passed > 0 &&
    row.after.runs &&
    row.after.passed === row.after.runs
  ) {
    // Some runs find the point on their own: no proof, and no reason to
    // reject the rule either.
    row.outcome = 'may help, a person decides';
    row.note = [sides, uncounted].filter(Boolean).join('; ');
  } else {
    row.outcome = 'not proven';
    row.note = uncounted || sides;
  }
}

// ---- main ---------------------------------------------------------------------------
const started = Date.now();
// Hard stops come before the first paid call.
{
  const old = ['spec', 'tech'].filter((cmd) => {
    const f = path.join(repo, '.awos', 'commands', `${cmd}.md`);
    return (
      !fs.existsSync(f) || !fs.readFileSync(f, 'utf8').includes('lessons.md')
    );
  });
  if (old.length)
    die(
      `the installed ${old.map((c) => `.awos/commands/${c}.md`).join(' and ')} read no lessons file: update AWOS in the project before an eval can prove a rule`
    );
}
const errorText = (e) =>
  String(e?.message || e)
    .split('\n')
    .filter(Boolean)
    .slice(0, 3)
    .join(' ')
    .slice(0, 400);
const casesRoot = path.join(repo, 'context', 'evals', 'cases');
// A closed, unmerged evals pull request rejected its rows. The closed pull
// request is the record: the workflow reads it back on every run, so its
// fixes are skipped here and nothing is written for them. A record in the
// project would need a pull request of its own.
const rejected = o.rejected
  ? fs
      .readFileSync(path.resolve(o.rejected), 'utf8')
      .split(/\s+/)
      .filter((x) => /^[0-9a-f]{7,40}$/.test(x))
  : [];
const isRejected = (fix) =>
  Boolean(fix) && rejected.some((r) => fix.startsWith(r));
const candFile = path.join(work, 'candidates.json');
say('find: blaming the fixes on the default branch');
// find exits 3 when the default branch has no spec directory: the job then
// writes a short report and ends without an error, so a project that has no
// spec yet does not fail every week.
const NO_SPECS_EXIT = 3;
const findRun = evals(['find', '--json', candFile], { allowFail: true });
if (findRun.status === NO_SPECS_EXIT) {
  const why = (findRun.err || '').trim().replace(/^evals: /, '');
  const report = [
    '## Evals: nothing to evaluate',
    '',
    `The default branch has no spec, so no fix can be linked to one (${why}). The job ran no model call. Write the first spec with \`/awos:spec\` and merge it; the next run evaluates the fixes that follow it.`,
    '',
    '<!-- awos-evals fixes:  -->',
  ].join('\n');
  fs.writeFileSync(path.join(work, 'report.md'), report + '\n');
  fs.writeFileSync(
    path.join(work, 'summary.json'),
    JSON.stringify({ noSpecs: true, cost: { total: 0 }, rows: [] }, null, 2) +
      '\n'
  );
  process.stdout.write(report + '\n');
  say(`report: ${path.join(work, 'report.md')}`);
  process.exit(0);
}
if (findRun.status !== 0)
  die(
    `evals find failed (${findRun.status}): ${(findRun.err || findRun.out).trim()}`
  );
const found = readJson(candFile, null);
if (!found) die(`find wrote no ${candFile}`);
// An answer key is the functional or the technical spec as the fix amended
// it: a fix that only ticked tasks.md or run.md cannot calibrate a question.
const keyed = (c) => c.links.some((l) => (l.answer || []).length);
let pool0;
const rows = [];
if (o.fix.length) {
  pool0 = [];
  for (const f of o.fix) {
    const c = found.candidates.find((x) => x.fix.startsWith(f));
    if (!c)
      rows.push({
        fix: f,
        title: '',
        outcome: 'skipped',
        note: 'not a candidate',
      });
    else if (c.status !== 'new')
      rows.push({
        fix: c.fix,
        title: c.title,
        outcome: 'skipped',
        note: `already ${c.status}`,
      });
    else if (!keyed(c))
      rows.push({
        fix: c.fix,
        title: c.title,
        outcome: 'skipped',
        note: 'the fix did not change the spec: no answer key to calibrate the question',
      });
    else pool0.push(c);
  }
} else if (o.case.length) pool0 = [];
else
  pool0 = found.candidates.filter(
    (c) => c.status === 'new' && !isRejected(c.fix)
  );
const skippedRejected = found.candidates.filter(
  (c) => c.status === 'new' && isRejected(c.fix)
).length;
const queue = pool0.filter(keyed);
say(
  `candidates: ${found.summary.candidatesNew} new, ${found.candidates.filter((c) => c.status === 'new' && keyed(c)).length} with an answer key; taking up to ${MAX}`
);

// One candidate: the card, its decision and, for a business or a technical
// case, the proof. Returns false when the card reading gave no proposal: the
// candidate stays new and does not use up a place of --max-cases.
async function oneCandidate(c, row) {
  const link = c.links
    .filter((l) => (l.answer || []).length)
    .sort((a, b) => b.share - a.share)[0];
  row.spec = link.spec;
  say(`card ${short(c.fix)}: ${c.title}`);
  const p = await propose(c, link);
  if (!p) {
    row.outcome = 'skipped';
    row.note = 'the card reading returned no valid proposal twice';
    return false;
  }
  Object.assign(row, {
    proposed: p.outcome,
    bug: p.bug || '',
    reason: p.reason || '',
  });
  if (p.outcome === 'drop') {
    evals([
      'drop',
      '--fix',
      c.fix,
      '--reason',
      `proposed: ${p.reason || 'not an escape'}`,
    ]);
    row.outcome = 'dropped';
    return true;
  }
  const keep = [
    'keep',
    '--fix',
    c.fix,
    '--class',
    p.outcome,
    '--spec',
    link.spec,
    '--question',
    String(p.question || p.reason || 'Recorded only.'),
  ];
  if (p.outcome !== 'infrastructure') keep.push('--lesson', String(p.lesson));
  let request = null;
  if (p.outcome === 'business') {
    request = await requestFor(c, link, p.functionalBefore);
    if (request) {
      // A key of the bug in the request would count as a leak in every run.
      const scrub = (c.keys || []).filter(
        (k) => !keysIn(link.spec).includes(k)
      );
      let text = request.text;
      for (const k of scrub) text = text.split(k).join('');
      const f = path.join(work, `input-${short(c.fix)}.txt`);
      fs.writeFileSync(f, text.replace(/[ \t]{2,}/g, ' ').trim() + '\n');
      keep.push('--input-file', f);
    }
  }
  if (o.force) keep.push('--force');
  let k = evals(keep, { allowFail: true });
  // Another fix with the same ticket key already has the default id.
  const taken = (k.err || '').match(/case "([^"]+)" exists/);
  if (k.status !== 0 && taken && !o.force)
    k = evals([...keep, '--id', `${taken[1]}-${c.fix.slice(0, 7)}`], {
      allowFail: true,
    });
  const id = (k.out.match(/cases\/([^/]+)\/case\.json/) || [])[1];
  if (k.status !== 0 || !id) {
    // keep refuses for a reason that does not change between runs: record
    // it, so the candidate is not proposed and paid for again every night.
    const why = errorText(k.err || k.out);
    evals(['drop', '--fix', c.fix, '--reason', `not kept: ${why}`], {
      allowFail: true,
    });
    row.outcome = 'dropped';
    row.note = `not kept: ${why}`;
    return true;
  }
  Object.assign(row, {
    id,
    question: p.question || '',
    lesson: p.lesson || '',
  });
  if (p.outcome === 'infrastructure') {
    row.outcome = 'recorded';
    row.note = 'infrastructure: no eval runs for it';
    return true;
  }
  if (p.outcome === 'business' && !request) {
    row.outcome = 'needs input';
    row.note = `no original request found: put it under "${id}" in ${INPUTS_FILE}; the next run takes the case`;
    return true;
  }
  if (request) row.input = request.from;
  await runCase(row, link);
  return true;
}

let taken = 0;
let cards = 0;
// The weekly run first takes the business cases that waited for a request
// and now have one in the inputs file: a person asked for them. Each uses a
// place of --max-cases.
if (!o.fix.length && !o.case.length && fs.existsSync(casesRoot))
  for (const id of fs.readdirSync(casesRoot).sort()) {
    if (taken >= MAX) break;
    const c = readJson(path.join(casesRoot, id, 'case.json'), null);
    if (
      c?.class !== 'business' ||
      String(c.input || '').trim() ||
      isRejected(c.fix) ||
      !waitingInput(c)
    )
      continue;
    taken++;
    await runKept(id);
  }

for (const c of queue) {
  // A card that keeps failing must not make the job read every candidate.
  if (taken >= MAX || cards >= 2 * MAX) break;
  cards++;
  const row = { fix: c.fix, title: c.title, outcome: '', note: '' };
  rows.push(row);
  try {
    if (await oneCandidate(c, row)) taken++;
  } catch (e) {
    taken++;
    row.outcome = 'not run';
    row.note = errorText(e);
  }
}

// A kept case run again: by --case, or by the weekly run when a business case
// waits for its request and the request is now in the inputs file.
async function runKept(id) {
  const caseFile = path.join(casesRoot, id, 'case.json');
  const theCase = readJson(caseFile, null);
  const row = {
    fix: theCase?.fix || '',
    title: theCase?.title || id,
    id,
    outcome: '',
    note: '',
  };
  rows.push(row);
  if (!theCase) {
    row.outcome = 'skipped';
    row.note = `no case "${id}"`;
    return;
  }
  Object.assign(row, {
    proposed: theCase.class,
    question: theCase.question,
    lesson: theCase.lesson || '',
  });
  if (!['business', 'technical'].includes(theCase.class)) {
    row.outcome = 'recorded';
    row.note = `${theCase.class}: no eval runs for it`;
    return;
  }
  if (theCase.class === 'business' && !String(theCase.input || '').trim()) {
    const given = waitingInput(theCase);
    if (!given) {
      row.outcome = 'needs input';
      row.note = `put the original request under "${id}" in ${INPUTS_FILE}`;
      return;
    }
    // The case keeps the request it was run with.
    theCase.input = given.text;
    fs.writeFileSync(caseFile, JSON.stringify(theCase, null, 2) + '\n');
    row.input = given.from;
  }
  say(`case ${id}: ${theCase.title}`);
  try {
    await runCase(row, { spec: path.basename(theCase.spec) });
  } catch (e) {
    row.outcome = 'not run';
    row.note = errorText(e);
  }
}
function waitingInput(theCase) {
  const spec = path.basename(theCase.spec || '');
  return inputFor({
    fix: theCase.fix,
    spec,
    specKey: keysIn(spec)[0],
    keys: theCase.scrub || [],
    id: theCase.id,
  });
}

for (const id of o.case) await runKept(id);

// ---- report -------------------------------------------------------------------------
const usd = (n) => `$${n.toFixed(2)}`;
const total = cost.triage + cost.generation + cost.grading;
const cell = (s) =>
  String(s || '')
    .replace(/\|/g, '\\|')
    .replace(/\s+/g, ' ')
    .trim();
const lines = [
  `## Evals: what the fixes on \`${found.summary.branch}\` teach the specs`,
  '',
  `Scanned up to \`${short(found.summary.tip)}\`. ${found.summary.candidatesNew} candidates were not decided; ${taken} were taken in this run${o.fix.length ? ' (named with --fix or --case)' : ` (at most ${MAX})`}. Spec runs: ${RUNS} without the rule and ${RUNS} with it on \`${MODEL}\`; cards and grading on \`${JUDGE}\`.`,
  ...(skippedRejected
    ? [
        '',
        `${skippedRejected} fixes were skipped: a closed evals pull request rejected them.`,
      ]
    : []),
  '',
  '| Fix | Bug | Proposed | Outcome | Without the rule | With the rule | Proposed rule |',
  '|---|---|---|---|---|---|---|',
  ...rows.map((r) =>
    [
      '',
      `\`${short(r.fix)}\` ${cell(r.title)}`,
      cell(r.bug),
      cell(r.proposed),
      cell(`${r.outcome}${r.note ? `: ${r.note}` : ''}`),
      r.before ? `${r.before.passed} of ${r.before.runs}` : '',
      r.after ? `${r.after.passed} of ${r.after.runs}` : '',
      cell(r.lesson),
      '',
    ]
      .join(' | ')
      .trim()
  ),
  '',
  `Cost: ${usd(total)} (spec runs ${usd(cost.generation)}, grading ${usd(cost.grading)}, cards ${usd(cost.triage)}). Time: ${Math.round((Date.now() - started) / 60000)} min.`,
  '',
  'A rule is added to `context/product/lessons.md` only when every run without it missed the point and every run with it covered it; the other rows keep their case and results and add no rule. To keep the rule of a row that says it may help, add it to that file by hand on this branch. Merge to accept every row. Close the pull request to reject all of them: every later run reads the closed pull request and skips its fixes. To reject one row, delete its case directory and its line in `context/product/lessons.md`, and add `{ "fix": "<full sha>", "reason": "rejected in review" }` to `context/evals/dropped.json`; without that entry the next run proposes the fix again.',
  '',
  // The fixes this pull request decides, read back by the workflow when the
  // pull request is closed without a merge (--rejected).
  `<!-- awos-evals fixes: ${rows
    .filter((r) => /^[0-9a-f]{40}$/.test(r.fix) && r.outcome !== 'skipped')
    .map((r) => r.fix)
    .join(' ')} -->`,
];
fs.writeFileSync(path.join(work, 'report.md'), lines.join('\n') + '\n');
fs.writeFileSync(
  path.join(work, 'summary.json'),
  JSON.stringify(
    {
      tip: found.summary.tip,
      model: MODEL,
      judge: JUDGE,
      runs: RUNS,
      cost: { ...cost, total },
      rows,
    },
    null,
    2
  ) + '\n'
);
process.stdout.write(lines.join('\n') + '\n');
say(`report: ${path.join(work, 'report.md')}`);
