#!/usr/bin/env node
// Evals from post-release bugs (plugins/evals). Deterministic half of the
// plugin: no model, no network, no dependencies.
//
//   find       which fix repaired which spec (git blame, run.md) -> candidates
//   card       everything git knows about one candidate
//   keep|drop  record a triage decision (case.json / dropped.json)
//   lesson     add a kept case's rule to context/product/lessons.md
//   list       the kept cases with their recorded results
//   setup      a standalone tree at the commit before the spec was written
//   answer     the spec before and after the fix, to calibrate the question
//   generated  the document a run wrote in a tree, and a leak check
//   score      pass rate over graded runs; a pass needs a verbatim quote
//
// The model half (cards, spec runs, grading) is ci.mjs next to this script.

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const USAGE = `Usage: evals.mjs <verb> [options]

  find      [--since YYYY-MM-DD] [--horizon 30] [--limit 40] [--json <file>]
  card      <fix sha>
  keep      --fix <sha> --class business|technical|infrastructure
            --question <text> [--spec <dir>] [--input <text> | --input-file <f>]
            [--lesson <text>] [--command <slash command>] [--id <id>]
            [--scrub k1,k2] [--force]
  keep      --spec <dir> --control --class business|technical
            --question <text> [--input ...] [--id <id>]
  drop      --fix <sha> --reason <text>
  lesson    --case <id>
  list
  setup     --case <id> --dir <new dir> [--with <path>]... [--base-awos]
  answer    --case <id> --out <dir>
  generated --case <id> --dir <tree>
  score     --case <id> [--expect pass|fail] [--record before|after]
            <tree or file>...

Common: --repo <path> (default: current directory), --branch <name>,
        --key-pattern <regex> (ticket keys; default Jira-style ABC-123)`;

// ---- arguments --------------------------------------------------------------
const BOOL = new Set(['control', 'force', 'help', 'base-awos']);
const MULTI = new Set(['with']);
function parseArgs(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      o._.push(a);
      continue;
    }
    const k = a.slice(2);
    if (BOOL.has(k)) o[k] = true;
    else if (MULTI.has(k)) (o[k] ||= []).push(argv[++i]);
    else o[k] = argv[++i];
  }
  return o;
}
const die = (msg) => {
  process.stderr.write(`evals: ${msg}\n`);
  process.exit(2);
};
const need = (o, k, verb) =>
  o[k] === undefined || o[k] === true
    ? die(`${verb} needs --${k}`)
    : String(o[k]);

// ---- git --------------------------------------------------------------------
function gitFor(repo) {
  const run = (args, extra = {}) =>
    execFileSync('git', ['-C', repo, ...args], {
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'ignore'],
      ...extra,
    });
  const git = (...a) => run(a);
  const tryGit = (...a) => {
    try {
      return run(a);
    } catch {
      return '';
    }
  };
  return { git, tryGit, run };
}
const lines = (s) => s.split('\n').filter(Boolean);

function defaultBranch(tryGit) {
  const head = tryGit('symbolic-ref', '--short', 'refs/remotes/origin/HEAD')
    .trim()
    .replace(/^origin\//, '');
  if (head && tryGit('rev-parse', '--verify', '-q', head)) return head;
  for (const b of ['main', 'master'])
    if (tryGit('rev-parse', '--verify', '-q', b)) return b;
  return tryGit('rev-parse', '--abbrev-ref', 'HEAD').trim() || 'HEAD';
}

// ---- what counts as what ----------------------------------------------------
const SPEC_ROOT = 'context/spec';
// The exit code of find on a branch with no spec directory.
const NO_SPECS_EXIT = 3;
const SPEC_DOCS = ['functional-spec.md', 'technical-considerations.md'];
// A headless run has nobody to answer a permission prompt, so a tool that
// would prompt is denied and the run writes no document. These flags allow
// what a spec command needs and nothing wider: file edits in the tree, the
// AWOS scripts, the web lane, and the read of AWOS_UNATTENDED.
const RUN_PERMISSIONS = [
  '--permission-mode acceptEdits',
  '--allowedTools',
  "'Bash(printenv AWOS_UNATTENDED)'",
  "'Bash(.awos/scripts/*)'",
  "'Bash(bash .awos/scripts/*)'",
  "'Bash(node .awos/scripts/*)'",
  `'Bash(node ".awos/scripts/*)'`,
  'WebSearch',
  'WebFetch',
  // A run that schedules its own wake-up does not exit until it fires, long
  // after the document is written.
  '--disallowedTools ScheduleWakeup CronCreate',
].join(' ');
// What the installer writes: the commands, templates and scripts, the
// wrappers, and the agents AWOS ships.
const AWOS_PATHS = ['.awos', '.claude/commands/awos', '.claude/agents/awos'];
const EVALS_ROOT = 'context/evals';
// Read by /awos:spec (first section) and /awos:tech (second section).
const LESSONS_FILE = 'context/product/lessons.md';
const LESSON_SECTIONS = {
  business: '## Functional spec',
  technical: '## Technical spec',
};
const LESSONS_HEADER = `# Lessons

Rules learned from bugs that a spec should have prevented. \`/awos:spec\` reads the "Functional spec" section and \`/awos:tech\` reads the "Technical spec" section before they draft. One rule per line. The evals plugin adds a rule when an eval run proves it; edit or remove a rule by hand when it stops being true.

${LESSON_SECTIONS.business}

${LESSON_SECTIONS.technical}
`;
// Paths that are not product code: specs, docs, agent config, lockfiles.
const EXCLUDE = [
  ':(exclude)context/**',
  ':(exclude).claude/**',
  ':(exclude).awos/**',
  ':(exclude,glob)**/*.md',
  ':(exclude,glob)**/package-lock.json',
  ':(exclude,glob)**/pnpm-lock.yaml',
  ':(exclude,glob)**/yarn.lock',
  ':(exclude,glob)**/*.lockfile',
  ':(exclude,glob)**/*.snap',
];
const isTest = (p) =>
  /(^|\/)(test|tests|__tests__|e2e)\/|\.(test|spec|it)\.[a-z]+$|Test\.kt$|IT\.kt$|Tests?\.java$|_test\.(go|py)$/i.test(
    p
  );
const FIX = /(^|[^a-z])(fix(es|ed)?|bug ?fix|hotfix|regression)([^a-z]|$)/i;
const TOOLING =
  /agent-config|\bci\b|github actions|dependabot|renovate|eslint/i;
// Words that look like a ticket key and are not one.
const NOT_A_KEY = /^(UTF|SHA|ISO|RFC|HTTP|TLS|SSL|MD|CVE|ES|IPV|X|V)-\d+$/i;
const DEFAULT_KEY = '\\b[A-Z][A-Z0-9]{1,9}-\\d+\\b';
// An origin counts when it wrote at least this share of the repaired lines.
const MIN_SHARE = 0.2;

// ---- the history model ------------------------------------------------------
function open(o) {
  let repo = path.resolve(o.repo || '.');
  if (!fs.existsSync(repo)) die(`${repo} does not exist`);
  repo = fs.realpathSync(repo);
  const g = gitFor(repo);
  if (!g.tryGit('rev-parse', '--git-dir'))
    die(`${repo} is not a git repository`);
  // A shallow clone has no history to blame: every scan would find nothing.
  if (g.tryGit('rev-parse', '--is-shallow-repository').trim() === 'true')
    die(
      `${repo} is a shallow clone: fetch the full history first (git fetch --unshallow, or actions/checkout with fetch-depth: 0)`
    );
  const branch = o.branch || defaultBranch(g.tryGit);
  const keyRe = new RegExp(o['key-pattern'] || DEFAULT_KEY, 'g');
  const keysOf = (s) => [
    ...new Set((s.match(keyRe) || []).filter((k) => !NOT_A_KEY.test(k))),
  ];
  const specDirs = lines(
    g.tryGit('ls-tree', '-d', '--name-only', `${branch}:${SPEC_ROOT}`)
  );
  const ctx = { repo, branch, keysOf, specDirs, info: new Map(), ...g };
  ctx.runMd = readRunMd(ctx);
  return ctx;
}

// A merge commit's subject is "Merge pull request ... from <branch>"; its
// title is the first body line. A squash commit's subject is the title.
const titleOf = (subject, body) => {
  if (/^Merge (pull request|branch)/.test(subject)) {
    const line = body.split('\n').find((l) => l.trim());
    return line ? line.trim() : subject;
  }
  return subject;
};
const branchOf = (subject) =>
  (subject.match(/from \S+?\/(\S+)$/) ||
    subject.match(/Merge branch '([^']+)'/) || [, ''])[1];

function commitInfo(ctx, sha) {
  if (ctx.info.has(sha)) return ctx.info.get(sha);
  const raw = ctx.tryGit(
    'log',
    '-1',
    '--format=%H%x1f%ct%x1f%cs%x1f%s%x1f%b',
    sha
  );
  if (!raw) return null;
  const [full, ct, date, subject, body = ''] = raw
    .replace(/\n$/, '')
    .split('\x1f');
  return describe(ctx, { sha: full, ct: Number(ct), date, subject, body });
}
function describe(ctx, c) {
  c.title = titleOf(c.subject, c.body);
  c.branch = branchOf(c.subject);
  c.keys = ctx.keysOf(`${c.title} ${c.branch}`);
  c.isFix = FIX.test(`${c.title} ${c.branch}`) && !/^Revert /.test(c.title);
  c.tooling = TOOLING.test(c.title);
  ctx.info.set(c.sha, c);
  return c;
}

// ---- source 2: run.md ---------------------------------------------------------
// /better:implement writes context/spec/<dir>/run.md with one `Committed: <sha>`
// per slice. That is the exact list of commits a spec produced, so a spec that
// has a run.md is linked through it and never through the path heuristic.
function readRunMd(ctx) {
  const byCommit = new Map(); // first-parent sha -> Set(spec dir)
  const specs = new Map(); // spec dir -> { status, shas, unresolved, open }
  if (!ctx.specDirs.length) return { byCommit, specs };
  let firstParent = null;
  const link = (sha, dir) => {
    if (!byCommit.has(sha)) byCommit.set(sha, new Set());
    byCommit.get(sha).add(dir);
  };
  for (const dir of ctx.specDirs) {
    const file = `${SPEC_ROOT}/${dir}/run.md`;
    const text = ctx.tryGit('show', `${ctx.branch}:${file}`);
    if (!text) continue;
    firstParent ||= new Set(
      lines(ctx.git('rev-list', '--first-parent', ctx.branch))
    );
    const entry = {
      status: (text.match(/^- Status:\s*(.+)$/m) || [, ''])[1].trim(),
      commits: 0,
      unresolved: 0,
      open: [],
    };
    const shas = [
      ...text.matchAll(/^- Committed:\s*`?([0-9a-f]{7,40})`?\s*$/gm),
    ].map((m) => m[1]);
    for (const s of shas) {
      const full = ctx
        .tryGit('rev-parse', '--verify', '-q', `${s}^{commit}`)
        .trim();
      if (!full) {
        entry.unresolved++;
        continue;
      }
      // A slice commit merged with a merge commit sits off the first-parent
      // line; blame --first-parent names the merge, so link the merge: the
      // oldest first-parent commit that descends from the slice commit.
      const onLine = firstParent.has(full)
        ? full
        : lines(
            ctx.tryGit('rev-list', '--ancestry-path', `${full}..${ctx.branch}`)
          )
            .filter((d) => firstParent.has(d))
            .pop();
      if (onLine) {
        link(onLine, dir);
        entry.commits++;
      } else entry.unresolved++;
    }
    // Squash and rebase merges rewrite the slice commits. The commit that
    // carried run.md onto the branch is then the one that carried the code.
    if (!entry.commits)
      for (const sha of lines(
        ctx.tryGit(
          'log',
          '--first-parent',
          ctx.branch,
          '--format=%H',
          '--',
          file
        )
      )) {
        link(sha, dir);
        entry.commits++;
      }
    const openBlock = (text.split(/^## Open[ \t]*$/m)[1] || '').split(
      /^## /m
    )[0];
    for (const l of openBlock.split('\n')) {
      const m = l.match(/^\s*-\s*(Failed twice\b.*)$/i);
      if (m) entry.open.push(m[1].trim());
    }
    specs.set(dir, entry);
  }
  return { byCommit, specs };
}

// ---- source 1: git ------------------------------------------------------------
const specCache = new Map();
function specsOf(ctx, sha) {
  if (specCache.has(sha)) return specCache.get(sha);
  let r;
  const viaRun = ctx.runMd.byCommit.get(sha);
  if (viaRun) r = { dirs: [...viaRun], how: 'run.md' };
  else {
    const c = commitInfo(ctx, sha) || { keys: [] };
    const hasRunMd = (d) => ctx.runMd.specs.has(d);
    let dirs = [
      ...new Set(
        lines(
          ctx.tryGit('diff', '--name-only', `${sha}^1`, sha, '--', SPEC_ROOT)
        )
          .map((f) => f.split('/')[2])
          .filter(Boolean)
      ),
    ].filter((d) => !hasRunMd(d));
    let how = dirs.length ? 'touched' : '';
    const byKey = ctx.specDirs.filter(
      (d) => !hasRunMd(d) && c.keys.some((k) => d.includes(k))
    );
    // A sweep that touched many spec directories (agent config, a reformat)
    // implemented none of them: keep only the ones its ticket names.
    if (dirs.length > 3) {
      dirs = dirs.filter((d) => byKey.includes(d));
      how = dirs.length ? 'touched+key' : 'broad';
    }
    // Fallback: the commit's ticket key is in a spec directory name.
    if (!dirs.length && how !== 'broad' && byKey.length) {
      dirs = byKey;
      how = 'key';
    }
    r = { dirs, how };
  }
  specCache.set(sha, r);
  return r;
}

function parseHunks(diff) {
  const files = new Map();
  let oldPath = null;
  for (const line of diff.split('\n')) {
    if (line.startsWith('--- ')) {
      oldPath = line === '--- /dev/null' ? null : line.slice(6);
    } else if (line.startsWith('@@') && oldPath) {
      const m = line.match(/^@@ -(\d+)(?:,(\d+))? /);
      const start = Number(m[1]);
      const n = m[2] === undefined ? 1 : Number(m[2]);
      if (!files.has(oldPath)) files.set(oldPath, { ranges: [], adds: 0 });
      if (n > 0) files.get(oldPath).ranges.push([start, start + n - 1]);
      else files.get(oldPath).adds++;
    }
  }
  return files;
}

function blame(ctx, parent, file, ranges) {
  const a = ['blame', '--first-parent', '-w', '-M', '--porcelain'];
  for (const [s, e] of ranges) a.push('-L', `${s},${e}`);
  a.push(parent, '--', file);
  const counts = new Map();
  for (const l of ctx.tryGit(...a).split('\n')) {
    const m = l.match(/^([0-9a-f]{40}) \d+ \d+(?: \d+)?$/);
    if (m) counts.set(m[1], (counts.get(m[1]) || 0) + 1);
  }
  return counts;
}

// One fix: the commits that wrote the lines it changed, and their specs.
function analyzeFix(ctx, f, horizon) {
  const diff = ctx.tryGit(
    'diff',
    '-U0',
    '-w',
    '--no-color',
    '--find-renames',
    `${f.sha}^1`,
    f.sha,
    '--',
    '.',
    ...EXCLUDE
  );
  const origins = new Map();
  const files = [];
  let pureAdds = 0;
  for (const [file, h] of parseHunks(diff)) {
    pureAdds += h.adds;
    if (!h.ranges.length) continue;
    files.push(file);
    for (const [sha, n] of blame(ctx, `${f.sha}^1`, file, h.ranges)) {
      if (sha === f.sha) continue;
      const o = origins.get(sha) || {
        lines: 0,
        files: new Set(),
        testLines: 0,
      };
      o.lines += n;
      o.files.add(file);
      if (isTest(file)) o.testLines += n;
      origins.set(sha, o);
    }
  }
  const total = [...origins.values()].reduce((s, o) => s + o.lines, 0);
  const list = [...origins.entries()]
    .map(([sha, o]) => {
      const c = commitInfo(ctx, sha) || {
        ct: f.ct,
        title: '',
        date: '',
        keys: [],
      };
      const sp = specsOf(ctx, sha);
      return {
        sha,
        title: c.title,
        date: c.date,
        days: Math.round((f.ct - c.ct) / 86400),
        lines: o.lines,
        share: total ? o.lines / total : 0,
        testOnly: o.testLines === o.lines,
        specs: sp.dirs,
        specHow: sp.how,
        sameTicket: c.keys.some((k) => f.keys.includes(k)),
      };
    })
    .sort((a, b) => b.lines - a.lines);
  // A fix counts against a spec when an origin linked to the spec wrote at
  // least MIN_SHARE of the repaired lines, is not test-only, and the fix
  // landed within the horizon.
  const links = new Map();
  for (const o of list) {
    if (o.testOnly || o.share < MIN_SHARE || o.days > horizon) continue;
    for (const s of o.specs) {
      const l = links.get(s) || {
        spec: s,
        origin: o.sha,
        originTitle: o.title,
        days: o.days,
        share: 0,
        how: o.specHow,
        sameTicket: false,
      };
      l.share += o.share;
      l.sameTicket ||= o.sameTicket;
      links.set(s, l);
    }
  }
  const amended = new Set(
    lines(
      ctx.tryGit('diff', '--name-only', `${f.sha}^1`, f.sha, '--', SPEC_ROOT)
    )
  );
  // The answer key is the spec document the fix amended. A fix that only
  // ticked tasks.md or updated run.md has none.
  for (const l of links.values())
    l.answer = [...amended].filter(
      (p) =>
        p.startsWith(`${SPEC_ROOT}/${l.spec}/`) &&
        SPEC_DOCS.includes(path.posix.basename(p))
    );
  return {
    sha: f.sha,
    date: f.date,
    title: f.title,
    keys: f.keys,
    tooling: f.tooling,
    changedFiles: files,
    pureAdds,
    blamedLines: total,
    origins: list,
    links: [...links.values()].sort((a, b) => b.share - a.share),
  };
}

function scan(ctx, o) {
  const horizon = Number(o.horizon || 30);
  const since =
    o.since ||
    lines(
      ctx.tryGit(
        'log',
        '--first-parent',
        ctx.branch,
        '--format=%cs',
        '--',
        SPEC_ROOT
      )
    ).pop();
  if (!since) return { since: null, horizon, commits: [], fixes: [] };
  const commits = ctx
    // A bare date means "that day at the current time of day" to git.
    .git(
      'log',
      '--first-parent',
      o.tip || ctx.branch,
      `--since=${/^\d{4}-\d{2}-\d{2}$/.test(since) ? `${since} 00:00:00` : since}`,
      '--format=%H%x1f%ct%x1f%cs%x1f%s%x1f%b%x1e'
    )
    .split('\x1e')
    .map((r) => r.replace(/^\n/, ''))
    .filter(Boolean)
    .map((r) => {
      const [sha, ct, date, subject, body = ''] = r.split('\x1f');
      return describe(ctx, { sha, ct: Number(ct), date, subject, body });
    });
  const fixes = commits.filter((c) => c.isFix);
  const results = [];
  fixes.forEach((f, i) => {
    if ((i + 1) % 25 === 0)
      process.stderr.write(`blamed ${i + 1}/${fixes.length}\n`);
    results.push(analyzeFix(ctx, f, horizon));
  });
  // Other fixes that changed the same files: the "same cause twice" signal.
  const byFile = new Map();
  for (const r of results)
    if (!r.tooling)
      for (const p of r.changedFiles) {
        if (isTest(p)) continue;
        if (!byFile.has(p)) byFile.set(p, []);
        byFile.get(p).push(r.sha);
      }
  for (const r of results)
    r.sameFiles = [
      ...new Set(r.changedFiles.flatMap((p) => byFile.get(p) || [])),
    ].filter((s) => s !== r.sha);
  return { since, horizon, commits, fixes: results };
}

// ---- triage records -----------------------------------------------------------
const casesDir = (ctx) => path.join(ctx.repo, EVALS_ROOT, 'cases');
const droppedFile = (ctx) => path.join(ctx.repo, EVALS_ROOT, 'dropped.json');
const readJson = (f, def) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return def;
  }
};
const writeJson = (f, v) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n');
};
function loadCases(ctx) {
  const dir = casesDir(ctx);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .sort()
    .map((id) => {
      const c = readJson(path.join(dir, id, 'case.json'), null);
      return (
        c && { ...c, results: readJson(path.join(dir, id, 'results.json'), {}) }
      );
    })
    .filter(Boolean);
}
function loadCase(ctx, id) {
  const file = path.join(casesDir(ctx), id, 'case.json');
  const c = readJson(file, null);
  if (!c)
    die(
      `no case "${id}" (${path.relative(ctx.repo, file)} is missing or not JSON)`
    );
  return c;
}
const short = (s) => (s || '').slice(0, 10);
const cell = (s) => String(s).replace(/\|/g, '\\|');
const pct = (x) => `${Math.round(100 * x)}%`;

// ---- find -----------------------------------------------------------------------
// The triage decision on each fix: `kept: <case id>`, `dropped` or `new`.
function decisions(ctx) {
  const kept = new Map(
    loadCases(ctx)
      .filter((c) => c.fix)
      .map((c) => [c.fix, c.id])
  );
  const dropped = new Set(readJson(droppedFile(ctx), []).map((d) => d.fix));
  return (sha) =>
    kept.has(sha)
      ? `kept: ${kept.get(sha)}`
      : dropped.has(sha)
        ? 'dropped'
        : 'new';
}

function triage(ctx, o) {
  // A project with no spec yet has nothing to evaluate. That is a result,
  // not an error, so it gets its own exit code for ci.mjs to report.
  if (!ctx.specDirs.length) {
    process.stderr.write(
      `evals: no ${SPEC_ROOT}/ directory on ${ctx.branch}: there is no spec to link a fix to\n`
    );
    process.exit(NO_SPECS_EXIT);
  }
  // The tip is read before the scan, so a fix merged during it is left to
  // the next triage rather than marked as offered.
  const tip = ctx.git('rev-parse', `${ctx.branch}^{commit}`).trim();
  const s = scan(ctx, { ...o, tip });
  const statusOf = decisions(ctx);
  const product = s.fixes.filter((r) => !r.tooling);
  const candidates = product
    .filter((r) => r.links.length)
    .map((r) => ({
      fix: r.sha,
      date: r.date,
      title: r.title,
      keys: r.keys,
      links: r.links,
      sameFiles: r.sameFiles,
      status: statusOf(r.sha),
    }))
    .sort(
      (a, b) =>
        (a.status === 'new' ? 0 : 1) - (b.status === 'new' ? 0 : 1) ||
        (b.links[0].answer.length ? 1 : 0) -
          (a.links[0].answer.length ? 1 : 0) ||
        b.links[0].share - a.links[0].share ||
        a.links[0].days - b.links[0].days
    );
  return { tip, s, product, candidates };
}

function cmdFind(o) {
  const ctx = open(o);
  const { tip, s, product, candidates } = triage(ctx, o);
  const openItems = [...ctx.runMd.specs].flatMap(([spec, e]) =>
    e.open.map((text) => ({ spec, text }))
  );
  const runMdSpecs = [...ctx.runMd.specs].map(([spec, e]) => ({
    spec,
    status: e.status,
    commits: e.commits,
    unresolved: e.unresolved,
  }));
  const specsHit = new Set(
    candidates.flatMap((c) => c.links.map((l) => l.spec))
  );
  const summary = {
    repo: path.basename(ctx.repo),
    branch: ctx.branch,
    tip,
    since: s.since,
    until: s.commits[0]?.date || s.since,
    horizon: s.horizon,
    changes: s.commits.length,
    specs: ctx.specDirs.length,
    fixes: s.fixes.length,
    productFixes: product.length,
    toolingFixes: s.fixes.length - product.length,
    candidates: candidates.length,
    candidatesNew: candidates.filter((c) => c.status === 'new').length,
    withAnswer: candidates.filter((c) => c.links.some((l) => l.answer.length))
      .length,
    nothingToBlame: product.filter((r) => !r.blamedLines).length,
    specsWithCandidates: specsHit.size,
    viaRunMd: candidates.filter((c) => c.links.some((l) => l.how === 'run.md'))
      .length,
    specsWithRunMd: runMdSpecs.length,
  };
  if (o.json)
    writeJson(path.resolve(o.json), {
      summary,
      candidates,
      openItems,
      runMdSpecs,
    });

  const limit = Number(o.limit || 40);
  const md = [];
  md.push(`# Eval candidates: ${summary.repo}`, '');
  md.push(
    `Window: ${summary.since} to ${summary.until} on \`${ctx.branch}\` (first-parent). A fix is a candidate when it changed lines that a spec's commit wrote at most ${summary.horizon} days before.`,
    ''
  );
  md.push('## Summary', '');
  md.push(
    `- Changes in the window: ${summary.changes}; specs in \`${SPEC_ROOT}\`: ${summary.specs}`
  );
  md.push(
    `- Fixes (title or branch says fix, bugfix, hotfix or regression): ${summary.fixes}. Product ${summary.productFixes}, tooling ${summary.toolingFixes}`
  );
  md.push(
    `- Candidates (product fixes linked to a spec): ${summary.candidates}, in ${summary.specsWithCandidates} specs. Not triaged yet: ${summary.candidatesNew}`
  );
  md.push(
    `- Candidates whose fix also changed the spec (an answer key): ${summary.withAnswer}`
  );
  md.push(
    `- Specs with a \`run.md\`: ${summary.specsWithRunMd}; candidates linked through one: ${summary.viaRunMd}`
  );
  md.push(
    `- Product fixes with nothing to blame (they only add lines, or change excluded paths): ${summary.nothingToBlame}`
  );
  md.push('', '## Candidates', '');
  if (!candidates.length) md.push('None.');
  else {
    md.push(
      '| Fix | Date | Title | Spec | Days after | Share | Link | Spec amended | Same files | Status |'
    );
    md.push('|---|---|---|---|---|---|---|---|---|---|');
    for (const c of candidates.slice(0, limit)) {
      const l = c.links[0];
      md.push(
        `| \`${short(c.fix)}\` | ${c.date} | ${cell(c.title)} | ${cell(l.spec)}${c.links.length > 1 ? ` (+${c.links.length - 1})` : ''} | ${l.days} | ${pct(l.share)} | ${l.how} | ${l.answer.length ? 'yes' : 'no'} | ${c.sameFiles.length || ''} | ${c.status} |`
      );
    }
    if (candidates.length > limit)
      md.push(
        '',
        `${candidates.length - limit} more: pass \`--limit ${candidates.length}\` or read the JSON.`
      );
  }
  if (openItems.length) {
    md.push('', '## Open items in run.md (class: agreement unclear)', '');
    for (const i of openItems) md.push(`- ${i.spec}: ${i.text}`);
  }
  md.push('', '## Limits', '');
  md.push(
    '- A fix is found by its title or branch name. A fix titled without the word is missed; a feature titled "fix" is listed.'
  );
  md.push(
    '- Only changed or deleted lines are blamed. A fix that only adds lines (a missed case) has no origin here.'
  );
  md.push(
    "- Link `run.md`: the origin commit is one the spec's `run.md` records as `Committed:`. Link `touched`: the origin commit changed the spec directory. Link `key`: its ticket key is in the directory name."
  );
  md.push(
    '- A commit that changed more than three spec directories links only to those its ticket key names.'
  );
  md.push(
    '- The precision of the links is not measured. Read the card before you keep a candidate.'
  );
  process.stdout.write(md.join('\n') + '\n');
}

// ---- card ---------------------------------------------------------------------
function fixRecord(ctx, sha, horizon) {
  const full = ctx
    .tryGit('rev-parse', '--verify', '-q', `${sha}^{commit}`)
    .trim();
  if (!full) die(`no commit "${sha}" in ${ctx.repo}`);
  return analyzeFix(ctx, commitInfo(ctx, full), horizon);
}

// The version of a document that the origin commit was built from: the last
// commit, at or before the origin, that changed the document. Usually that
// is the commit that first wrote it; for a spec delivered in increments it
// is the amendment the buggy increment came with. The run starts from the
// tree before that commit.
function docHistory(ctx, file, from) {
  return ctx
    .tryGit(
      'log',
      '--first-parent',
      '-m',
      '--follow',
      '--name-only',
      '--format=%x1e%H',
      from,
      '--',
      file
    )
    .split('\x1e')
    .map((r) => lines(r))
    .filter((r) => r.length > 1)
    .map(([commit, name]) => ({ commit, path: name }));
}
function docVersion(ctx, file, origin) {
  const all = docHistory(ctx, file, ctx.branch);
  if (!all.length) return null;
  const birth = all[all.length - 1];
  // Read from the origin when there is one; a control case has none, and a
  // spec directory renamed after the origin is not found under its new name.
  const upTo = origin ? docHistory(ctx, file, origin) : [];
  const v = upTo[0] || birth;
  const parent = ctx
    .tryGit('rev-parse', '--verify', '-q', `${v.commit}^1`)
    .trim();
  return {
    ...v,
    parent,
    birth: birth.commit,
    amendment: v.commit !== birth.commit,
  };
}

function basesFor(ctx, spec, origin) {
  return {
    functional: docVersion(
      ctx,
      `${SPEC_ROOT}/${spec}/functional-spec.md`,
      origin
    ),
    technical: docVersion(
      ctx,
      `${SPEC_ROOT}/${spec}/technical-considerations.md`,
      origin
    ),
  };
}

function cmdCard(o) {
  const ctx = open(o);
  const sha = o._[0] || die('card needs a fix sha');
  const r = fixRecord(ctx, sha, Number(o.horizon || 30));
  const c = ctx.info.get(r.sha);
  const md = [];
  md.push(`# Fix \`${short(r.sha)}\`: ${r.title}`, '');
  md.push(`- Date: ${r.date}`);
  md.push(`- Ticket keys: ${r.keys.join(', ') || 'none'}`);
  const shown = r.changedFiles.slice(0, 8).join(', ');
  const rest = r.changedFiles.length - 8;
  md.push(
    `- Changed product files (${r.changedFiles.length}): ${shown || 'none'}${rest > 0 ? `, and ${rest} more` : ''}`
  );
  if (r.pureAdds)
    md.push(`- Hunks that only add lines (no origin): ${r.pureAdds}`);
  const body = c.body.trim();
  if (body)
    md.push(
      '',
      '## Commit message',
      '',
      ...body
        .split('\n')
        .slice(0, 25)
        .map((l) => `> ${l}`)
    );
  md.push('', '## Origins (who wrote the lines the fix changed)', '');
  if (!r.origins.length)
    md.push('None: the fix changed no line that an earlier commit wrote.');
  else {
    md.push(
      '| Origin | Date | Days before the fix | Share | Tests only | Spec | Link |',
      '|---|---|---|---|---|---|---|'
    );
    for (const g of r.origins.slice(0, 8))
      md.push(
        `| \`${short(g.sha)}\` ${cell(g.title)} | ${g.date} | ${g.days} | ${pct(g.share)} | ${g.testOnly ? 'yes' : 'no'} | ${cell(g.specs.join(', ') || 'none')} | ${g.specHow || ''} |`
      );
  }
  md.push('', '## Linked specs', '');
  if (!r.links.length)
    md.push('None within the horizon. This fix is not a candidate.');
  for (const l of r.links) {
    const b = basesFor(ctx, l.spec, l.origin);
    md.push(`### ${l.spec}`, '');
    md.push(
      `- Origin: \`${short(l.origin)}\` ${l.originTitle} (${l.days} days before the fix, ${pct(l.share)} of the repaired lines, link: ${l.how})`
    );
    const told = (d) =>
      !d
        ? 'not found'
        : d.amendment
          ? `amended in \`${short(d.commit)}\` (first written in \`${short(d.birth)}\`)`
          : `first written in \`${short(d.commit)}\``;
    md.push(
      `- The versions the origin was built from. Functional spec: ${told(b.functional)}; technical spec: ${told(b.technical)}`
    );
    if (!l.answer.length)
      md.push(
        '- The fix did not change the spec: no answer key. Write the question from the commit message.'
      );
    else {
      // The two documents a run regenerates come first; logs and review
      // files in the spec directory are named, not shown.
      const docs = l.answer.filter((p) =>
        SPEC_DOCS.some((d) => p.endsWith(`/${d}`))
      );
      md.push(
        `- The fix changed the spec (the answer key): ${l.answer.map((p) => p.split('/').pop()).join(', ')}`,
        '',
        '```diff'
      );
      const d = ctx
        .tryGit(
          'diff',
          '--no-color',
          '-U2',
          `${r.sha}^1`,
          r.sha,
          '--',
          ...(docs.length ? docs : l.answer)
        )
        .split('\n');
      md.push(...d.slice(0, 160));
      if (d.length > 160)
        md.push(
          `... ${d.length - 160} more lines: git diff ${short(r.sha)}^1 ${short(r.sha)} -- ${l.answer[0]}`
        );
      md.push('```');
    }
    md.push('');
  }
  process.stdout.write(md.join('\n') + '\n');
}

// ---- keep / drop / list ---------------------------------------------------------
const CLASSES = ['business', 'technical', 'infrastructure'];
const COMMANDS = { business: '/awos:spec', technical: '/awos:tech' };

function cmdKeep(o) {
  const ctx = open(o);
  const cls = need(o, 'class', 'keep');
  if (!CLASSES.includes(cls))
    die(`--class must be one of ${CLASSES.join(', ')}`);
  const question = need(o, 'question', 'keep');
  let spec = o.spec && String(o.spec).replace(/\/$/, '').split('/').pop();
  let rec = null;
  let link = null;
  if (o.control) {
    if (!spec) die('keep --control needs --spec <dir>');
    if (cls === 'infrastructure')
      die('a control case is business or technical');
  } else {
    rec = fixRecord(ctx, need(o, 'fix', 'keep'), Number(o.horizon || 36500));
    link = spec ? rec.links.find((l) => l.spec === spec) : rec.links[0];
    if (!spec && rec.links.length > 1)
      die(
        `the fix links to ${rec.links.length} specs; name one with --spec: ${rec.links.map((l) => l.spec).join(', ')}`
      );
    spec ||= link?.spec;
    if (!spec) die('the fix links to no spec; name one with --spec <dir>');
  }
  if (!ctx.specDirs.includes(spec))
    die(`no spec directory ${SPEC_ROOT}/${spec} on ${ctx.branch}`);
  const b = basesFor(ctx, spec, link?.origin);
  const doc = cls === 'technical' ? b.technical : b.functional;
  if (cls !== 'infrastructure') {
    if (!doc)
      die(
        `${spec} has no ${cls === 'technical' ? 'technical-considerations.md' : 'functional-spec.md'} in the history of ${ctx.branch}`
      );
    if (!doc.parent)
      die(
        `${spec} was written in the first commit of the repository: there is no earlier tree to start a run from`
      );
  }
  const input = o['input-file']
    ? fs.readFileSync(path.resolve(o['input-file']), 'utf8').trim()
    : o.input || '';
  const id = String(
    o.id ||
      rec?.keys[0] ||
      (rec ? `fix-${rec.sha.slice(0, 7)}` : `control-${spec}`)
  )
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-');
  const file = path.join(casesDir(ctx), id, 'case.json');
  if (fs.existsSync(file) && !o.force)
    die(
      `case "${id}" exists; pass --force to replace it or --id for another name`
    );
  const specKeys = ctx.keysOf(spec);
  const theCase = {
    id,
    title: rec ? rec.title : `control: ${spec}`,
    class: cls,
    control: Boolean(o.control),
    spec: `${SPEC_ROOT}/${spec}`,
    fix: rec?.sha || null,
    origin: link?.origin || null,
    link: link?.how || null,
    base: doc?.parent || null,
    specCommit: doc?.commit || null,
    amendment: Boolean(doc?.amendment),
    specPath: doc?.path || null,
    command: o.command || COMMANDS[cls] || null,
    input,
    question,
    lesson: o.lesson || '',
    answer: link?.answer || [],
    // Lines that name the bug's own ticket give the answer away. The spec's
    // ticket is the feature itself, so it stays.
    scrub: o.scrub
      ? String(o.scrub)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : (rec?.keys || []).filter((k) => !specKeys.includes(k)),
  };
  writeJson(file, theCase);
  if (rec) {
    const left = readJson(droppedFile(ctx), []).filter(
      (d) => d.fix !== rec.sha
    );
    if (fs.existsSync(droppedFile(ctx))) writeJson(droppedFile(ctx), left);
  }
  const rel = path.relative(ctx.repo, file);
  process.stdout.write(`Wrote ${rel}\n`);
  if (cls === 'infrastructure')
    process.stdout.write(
      'An infrastructure case is recorded only: no eval runs for it.\n'
    );
  else if (cls === 'business' && !input)
    process.stdout.write(
      `The case has no input. Put the original request (the ticket text) in "input" of ${rel} before setup.\n`
    );
}

function cmdDrop(o) {
  const ctx = open(o);
  const full = ctx
    .tryGit('rev-parse', '--verify', '-q', `${need(o, 'fix', 'drop')}^{commit}`)
    .trim();
  if (!full) die(`no commit "${o.fix}"`);
  const reason = need(o, 'reason', 'drop');
  const list = readJson(droppedFile(ctx), []).filter((d) => d.fix !== full);
  list.push({ fix: full, title: commitInfo(ctx, full).title, reason });
  writeJson(droppedFile(ctx), list);
  process.stdout.write(`Dropped ${short(full)}: ${reason}\n`);
}

// ---- lesson ----------------------------------------------------------------------
function cmdLesson(o) {
  const ctx = open(o);
  const c = loadCase(ctx, need(o, 'case', 'lesson'));
  const heading = LESSON_SECTIONS[c.class];
  if (!heading)
    die(
      `case "${c.id}" is ${c.class}: only a business or a technical case has a rule for a spec`
    );
  const rule = String(c.lesson || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!rule)
    die(
      `case "${c.id}" has no lesson: put one general line in "lesson" of ${EVALS_ROOT}/cases/${c.id}/case.json`
    );
  // The rule must survive setup's scrub, which drops lines that name the bug.
  const named = (c.scrub || []).find((k) => rule.includes(k));
  if (named)
    die(
      `the lesson names ${named}: state the rule without the ticket, or an eval run will remove the line`
    );
  const file = path.join(ctx.repo, LESSONS_FILE);
  const tag = `(case: ${c.id})`;
  const entry = `- ${rule} ${tag}`;
  const text = fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8')
    : LESSONS_HEADER;
  let rows = text.replace(/\n+$/, '').split('\n');
  const had = rows.some((l) => l.includes(tag));
  rows = rows.filter((l) => !l.includes(tag));
  let at = rows.findIndex((l) => l.trim() === heading);
  if (at === -1) {
    rows.push('', heading);
    at = rows.length - 1;
  }
  // The section runs to the next heading, or to the end of the file.
  let end = rows.findIndex((l, i) => i > at && /^## /.test(l));
  if (end === -1) end = rows.length;
  const body = rows.slice(at + 1, end);
  while (body.length && !body[body.length - 1].trim()) body.pop();
  while (body.length && !body[0].trim()) body.shift();
  body.push(entry);
  rows.splice(
    at + 1,
    end - (at + 1),
    '',
    ...body,
    ...(end < rows.length ? [''] : [])
  );
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.join('\n') + '\n');
  process.stdout.write(
    `${had ? 'Updated' : 'Added'} the rule of case "${c.id}" under "${heading.slice(3)}" in ${LESSONS_FILE}\n`
  );
}

const rate = (r) => (r ? `${r.passed} of ${r.runs}` : '');
function cmdList(o) {
  const ctx = open(o);
  const cases = loadCases(ctx);
  if (!cases.length) {
    process.stdout.write(`No cases in ${EVALS_ROOT}/cases.\n`);
    return;
  }
  const md = [
    '| Case | Class | Spec | Before the context fix | After | Question |',
    '|---|---|---|---|---|---|',
  ];
  for (const c of cases)
    md.push(
      `| ${c.id}${c.control ? ' (control)' : ''} | ${c.class} | ${cell(c.spec.split('/').pop())} | ${rate(c.results.before)} | ${rate(c.results.after)} | ${cell(c.question)} |`
    );
  const scored = cases.filter((c) => !c.control && c.results.after);
  const closed = scored.filter(
    (c) =>
      c.results.after.passed === c.results.after.runs &&
      c.results.after.runs > 0
  );
  md.push(
    '',
    `Cases whose gap is closed in every run after the context fix: ${closed.length} of ${scored.length} scored (${cases.filter((c) => !c.control).length} cases, ${cases.filter((c) => c.control).length} controls).`
  );
  const weak = cases.filter(
    (c) => !c.control && c.results.before && c.results.before.passed > 0
  );
  if (weak.length)
    md.push(
      `Cases that pass before the context fix and so prove nothing: ${weak.map((c) => c.id).join(', ')}.`
    );
  process.stdout.write(md.join('\n') + '\n');
}

// ---- setup --------------------------------------------------------------------
const isBinary = (buf) => buf.subarray(0, 8000).includes(0);
function copyScrubbed(src, dst, keys, stats) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    for (const name of fs.readdirSync(src)) {
      if (name === '.git' || name === 'node_modules') continue;
      copyScrubbed(path.join(src, name), path.join(dst, name), keys, stats);
    }
    return;
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const buf = fs.readFileSync(src);
  stats.files++;
  if (!keys.length || isBinary(buf))
    return fs.writeFileSync(dst, buf, { mode: st.mode });
  const kept = buf
    .toString('utf8')
    .split('\n')
    .filter((l) => {
      const hit = keys.some((k) => l.includes(k));
      if (hit) stats.scrubbed++;
      return !hit;
    });
  fs.writeFileSync(dst, kept.join('\n'), { mode: st.mode });
}

// The real path of a directory that may not exist yet (symlinked temp roots).
function realDir(dir) {
  let head = dir;
  const tail = [];
  while (!fs.existsSync(head) && path.dirname(head) !== head) {
    tail.unshift(path.basename(head));
    head = path.dirname(head);
  }
  return path.join(fs.realpathSync(head), ...tail);
}

function cmdSetup(o) {
  const ctx = open(o);
  const c = loadCase(ctx, need(o, 'case', 'setup'));
  if (c.class === 'infrastructure')
    die(
      `case "${c.id}" is an infrastructure case: it is recorded only, no eval runs for it`
    );
  if (c.class === 'business' && !c.input)
    die(
      `case "${c.id}" has no input: put the original request in "input" of ${EVALS_ROOT}/cases/${c.id}/case.json`
    );
  const dir = realDir(path.resolve(need(o, 'dir', 'setup')));
  if (fs.existsSync(dir) && fs.readdirSync(dir).length)
    die(`${dir} exists and is not empty`);
  const inside = path.relative(ctx.repo, dir);
  if (!inside.startsWith('..') && !path.isAbsolute(inside))
    die(
      `${dir} is inside the repository: a run there could read the fix. Use a directory outside it`
    );
  if (!ctx.tryGit('rev-parse', '--verify', '-q', `${c.base}^{commit}`))
    die(
      `the base commit ${short(c.base)} of case "${c.id}" is not in this clone`
    );
  const withPaths = (o.with || []).map((p) => {
    const abs = path.resolve(ctx.repo, p);
    const rel = path.relative(ctx.repo, abs).split(path.sep).join('/');
    if (rel.startsWith('..')) die(`--with ${p} is outside the repository`);
    if (!fs.existsSync(abs)) die(`--with ${p} does not exist`);
    if (
      rel === EVALS_ROOT ||
      rel.startsWith(`${EVALS_ROOT}/`) ||
      rel === 'context' ||
      rel === '.'
    )
      die(`--with ${p} would copy the cases, which hold the answers`);
    if (
      rel === SPEC_ROOT ||
      rel.startsWith(`${c.spec}`) ||
      c.spec.startsWith(`${rel}/`)
    )
      die(`--with ${p} would copy the spec the run has to write`);
    return { abs, rel };
  });

  // The tree at the base commit, with no history: the run cannot read the fix.
  fs.mkdirSync(dir, { recursive: true });
  const index = path.join(
    os.tmpdir(),
    `evals-index-${process.pid}-${Date.now()}`
  );
  const env = { ...process.env, GIT_INDEX_FILE: index };
  try {
    ctx.run(['read-tree', c.base], { env });
    ctx.run(['checkout-index', '-a', '-f', `--prefix=${dir}${path.sep}`], {
      env,
    });
  } finally {
    fs.rmSync(index, { force: true });
  }
  fs.rmSync(path.join(dir, EVALS_ROOT), { recursive: true, force: true });
  // The spec directory as it was named at that commit.
  const treeSpec = c.specPath ? path.posix.dirname(c.specPath) : c.spec;
  const specDir = path.join(dir, ...treeSpec.split('/'));
  if (c.class === 'business') {
    // A spec first written by specCommit is absent at the base. An amended
    // one stays in its earlier version: that is what the run had to extend.
    if (!c.amendment) fs.rmSync(specDir, { recursive: true, force: true });
  } else {
    // The run writes the technical spec again, from the functional spec as
    // it was when this version of the technical spec was written.
    fs.rmSync(path.join(specDir, 'technical-considerations.md'), {
      force: true,
    });
    const fnFile = path.join(specDir, 'functional-spec.md');
    const text = ctx.tryGit(
      'show',
      `${c.specCommit}:${treeSpec}/functional-spec.md`
    );
    if (text) {
      fs.mkdirSync(specDir, { recursive: true });
      fs.writeFileSync(fnFile, text);
    } else if (!fs.existsSync(fnFile))
      die(
        `no functional-spec.md for ${c.spec} at ${short(c.specCommit)}: a technical case needs one`
      );
  }
  // The framework under test is the one installed in the working tree, not
  // the one the project had at the base commit: an old spec command reads no
  // lessons file. Both a before and an after tree get it, so the context fix
  // stays the only difference between them.
  const framework = [];
  if (!o['base-awos'])
    for (const rel of AWOS_PATHS) {
      const src = path.join(ctx.repo, ...rel.split('/'));
      if (!fs.existsSync(src)) continue;
      const dst = path.join(dir, ...rel.split('/'));
      fs.rmSync(dst, { recursive: true, force: true });
      copyScrubbed(src, dst, [], { files: 0, scrubbed: 0 });
      framework.push(rel);
    }
  const stats = { files: 0, scrubbed: 0 };
  for (const w of withPaths)
    copyScrubbed(w.abs, path.join(dir, w.rel), c.scrub || [], stats);

  const tree = gitFor(dir);
  const id = [
    '-c',
    'user.name=evals',
    '-c',
    'user.email=evals@localhost',
    '-c',
    'commit.gpgsign=false',
  ];
  tree.run(['init', '-q', '-b', 'eval']);
  // A hash: a run can read this config, and the case id is the ticket key.
  tree.run(['config', 'eval.case', caseMark(c.id)]);
  tree.run(['add', '-A', '-f']);
  tree.run([...id, 'commit', '-q', '--no-verify', '-m', 'eval base']);

  const prompt =
    c.class === 'business'
      ? `${c.command} ${c.input}`
      : `${c.command} ${path.posix.basename(treeSpec)}`;
  const promptFile = `${dir}.prompt.txt`;
  fs.writeFileSync(promptFile, prompt + '\n');
  const out = [
    `Tree: ${dir}`,
    `Case: ${c.id} (${c.class}); base ${short(c.base)}; context fix: ${withPaths.length ? withPaths.map((w) => w.rel).join(', ') : 'none (a run before the fix)'}`,
  ];
  out.push(
    framework.length
      ? `AWOS: the working tree's ${framework.join(', ')} (the version under test)`
      : o['base-awos']
        ? 'AWOS: as installed at the base commit (--base-awos)'
        : 'AWOS: none installed in the working tree; the tree has what the base commit had'
  );
  if (withPaths.length)
    out.push(
      `Copied ${stats.files} files; removed ${stats.scrubbed} lines that name ${(c.scrub || []).join(', ') || 'no key'}`
    );
  out.push(`Prompt: ${promptFile}`);
  out.push(
    `Run: cd '${dir}' && AWOS_UNATTENDED=1 claude -p "$(cat '${promptFile}')" --strict-mcp-config ${RUN_PERMISSIONS}`
  );
  process.stdout.write(out.join('\n') + '\n');
}

// ---- answer / generated / score --------------------------------------------------
function cmdAnswer(o) {
  const ctx = open(o);
  const c = loadCase(ctx, need(o, 'case', 'answer'));
  const outDir = path.resolve(need(o, 'out', 'answer'));
  const name =
    c.class === 'technical'
      ? 'technical-considerations.md'
      : 'functional-spec.md';
  const file = (c.answer || []).find((p) => p.endsWith(`/${name}`));
  if (!file) {
    process.stdout.write(
      `No answer key: the fix of case "${c.id}" did not change ${name}. The question cannot be calibrated.\n`
    );
    return;
  }
  const res = {};
  for (const [label, ref] of [
    ['before', `${c.fix}^1`],
    ['after', c.fix],
  ]) {
    const text = ctx.tryGit('show', `${ref}:${file}`);
    if (!text) {
      // The fix wrote the document: nothing before it to fail on.
      process.stdout.write(
        `No answer key: ${file} is not in ${ref}. The question cannot be calibrated.\n`
      );
      return;
    }
    res[label] = path.join(outDir, `${label}-${name}`);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(res[label], text);
  }
  process.stdout.write(
    `Before the fix (the question must fail): ${res.before}\nAfter the fix (the question must pass): ${res.after}\n`
  );
}

// Marks a tree with its case and does not name the ticket.
const caseMark = (id) =>
  crypto.createHash('sha256').update(id).digest('hex').slice(0, 16);
// A ticket key in any case: a case id is its key in lower case.
const namesKey = (text, key) =>
  new RegExp(
    `(?<![A-Za-z0-9])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![0-9])`,
    'i'
  ).test(text);

function generatedDoc(c, dir) {
  const tree = gitFor(dir);
  if (tree.tryGit('config', 'eval.case').trim() !== caseMark(c.id))
    die(`${dir} is not a tree that setup built for case "${c.id}"`);
  const changed = tree
    .tryGit('status', '--porcelain', '--untracked-files=all', '--', 'context')
    .split('\n')
    .filter(Boolean)
    .map((l) => l.slice(3).replace(/^"|"$/g, ''));
  const name =
    c.class === 'technical'
      ? 'technical-considerations.md'
      : 'functional-spec.md';
  const docs = changed.filter(
    (p) => p.endsWith(`/${name}`) && p.startsWith(`${SPEC_ROOT}/`)
  );
  const leaks = [];
  for (const p of changed) {
    const abs = path.join(dir, p);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
    const text = fs.readFileSync(abs, 'utf8');
    for (const k of c.scrub || [])
      if (namesKey(p, k)) leaks.push(`the path ${p} names ${k}`);
      else if (namesKey(text, k)) leaks.push(`${p} names ${k}`);
  }
  return {
    doc: docs.length ? path.join(dir, docs[0]) : null,
    more: docs.slice(1),
    leaks,
    name,
  };
}

function cmdGenerated(o) {
  const ctx = open(o);
  const c = loadCase(ctx, need(o, 'case', 'generated'));
  const g = generatedDoc(c, path.resolve(need(o, 'dir', 'generated')));
  if (!g.doc) die(`the run wrote no ${g.name} under ${SPEC_ROOT}/ in ${o.dir}`);
  process.stdout.write(`Document: ${g.doc}\nQuestion: ${c.question}\n`);
  if (g.more.length)
    process.stdout.write(
      `The run wrote more than one ${g.name}; also: ${g.more.join(', ')}\n`
    );
  for (const l of g.leaks) process.stdout.write(`LEAK: ${l}\n`);
}

const squash = (s) => s.replace(/\s+/g, ' ').trim();
function cmdScore(o) {
  const ctx = open(o);
  const c = loadCase(ctx, need(o, 'case', 'score'));
  if (!o._.length) die('score needs at least one tree or file');
  if (o.expect && !['pass', 'fail'].includes(o.expect))
    die('--expect is pass or fail');
  if (o.record && !['before', 'after'].includes(o.record))
    die('--record is before or after');
  const rows = [];
  for (const arg of o._) {
    const target = path.resolve(arg);
    if (!fs.existsSync(target)) die(`${arg} does not exist`);
    const isTree = fs.statSync(target).isDirectory();
    const g = isTree ? generatedDoc(c, target) : { doc: target, leaks: [] };
    const row = { run: path.basename(target), result: '', note: '' };
    rows.push(row);
    if (g.leaks.length) {
      row.result = 'LEAK';
      row.note = g.leaks.join('; ');
      continue;
    }
    if (!g.doc) {
      row.result = 'NO DOCUMENT';
      row.note = `the run wrote no ${g.name}`;
      continue;
    }
    const v = readJson(`${target}.verdict.json`, null);
    if (!v || typeof v.pass !== 'boolean') {
      row.result = 'NOT GRADED';
      row.note = `${path.basename(target)}.verdict.json is missing or has no boolean "pass"`;
      continue;
    }
    if (!v.pass) {
      row.result = 'FAIL';
      row.note = v.reason || '';
      continue;
    }
    // A pass is a claim until the quoted passage is found in the document.
    const quote = squash(String(v.quote || ''));
    if (quote.length < 12) {
      row.result = 'FAIL';
      row.note = 'the verdict says pass and quotes nothing';
    } else if (!squash(fs.readFileSync(g.doc, 'utf8')).includes(quote)) {
      row.result = 'FAIL';
      row.note = 'the quoted passage is not in the document';
    } else {
      row.result = 'PASS';
      row.note = `"${quote.length > 140 ? quote.slice(0, 140) + '…' : quote}"`;
    }
  }
  const counted = rows.filter(
    (r) => r.result === 'PASS' || r.result === 'FAIL'
  );
  const passed = counted.filter((r) => r.result === 'PASS').length;
  const out = [`Case ${c.id} (${c.class}): ${c.question}`, ''];
  out.push('| Run | Result | Note |', '|---|---|---|');
  for (const r of rows)
    out.push(`| ${cell(r.run)} | ${r.result} | ${cell(r.note)} |`);
  out.push(
    '',
    `Pass rate: ${passed} of ${counted.length}${rows.length > counted.length ? ` (${rows.length - counted.length} not counted)` : ''}`
  );
  let ok = true;
  if (o.expect) {
    ok =
      counted.length === rows.length &&
      counted.length > 0 &&
      (o.expect === 'pass' ? passed === counted.length : passed === 0);
    out.push(`Expected every run to ${o.expect}: ${ok ? 'met' : 'NOT met'}`);
  }
  if (o.record && !counted.length)
    out.push('Nothing recorded: no run was counted.');
  else if (o.record) {
    const file = path.join(casesDir(ctx), c.id, 'results.json');
    const results = readJson(file, {});
    results[o.record] = {
      date: new Date().toISOString().slice(0, 10),
      passed,
      runs: counted.length,
      notCounted: rows.length - counted.length,
    };
    writeJson(file, results);
    out.push(`Recorded as "${o.record}" in ${path.relative(ctx.repo, file)}`);
  }
  process.stdout.write(out.join('\n') + '\n');
  if (!ok) process.exit(1);
}

// ---- main -----------------------------------------------------------------------
const [verb, ...rest] = process.argv.slice(2);
const opts = parseArgs(rest);
const verbs = {
  find: cmdFind,
  card: cmdCard,
  keep: cmdKeep,
  drop: cmdDrop,
  lesson: cmdLesson,
  list: cmdList,
  setup: cmdSetup,
  answer: cmdAnswer,
  generated: cmdGenerated,
  score: cmdScore,
};
if (!verb || verb === 'help' || verb === '--help' || opts.help) {
  process.stdout.write(USAGE + '\n');
} else if (!verbs[verb]) {
  die(`unknown verb "${verb}"\n${USAGE}`);
} else {
  verbs[verb](opts);
}
