/**
 * Unit tests for src/utils/cli-args.js, plus an end-to-end check that the
 * installer refuses unknown flags before writing anything to the project.
 */

'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { parseCliArgs, USAGE } = require('../../src/utils/cli-args');
const { makeTempDir, removeTempDir } = require('../helpers/temp-project');

const repoRoot = path.resolve(__dirname, '..', '..');
const entry = path.join(repoRoot, 'index.js');

const createdDirs = [];
after(async () => {
  for (const d of createdDirs) await removeTempDir(d);
});

function runInstaller(args) {
  return makeTempDir().then((cwd) => {
    createdDirs.push(cwd);
    const res = spawnSync(process.execPath, [entry, ...args], {
      cwd,
      encoding: 'utf8',
      input: '',
    });
    return { ...res, cwd, written: fs.readdirSync(cwd) };
  });
}

test('no arguments → defaults', () => {
  assert.deepEqual(parseCliArgs([]), {
    help: false,
    version: false,
    dryRun: false,
    forceOverwrite: false,
    forcePreserve: false,
  });
});

test('known flags map to options', () => {
  const a = parseCliArgs(['--dry-run', '--no-overwrite']);
  assert.equal(a.dryRun, true);
  assert.equal(a.forcePreserve, true);
  assert.equal(a.forceOverwrite, false);
  assert.equal(parseCliArgs(['--overwrite']).forceOverwrite, true);
  assert.equal(parseCliArgs(['-h']).help, true);
  assert.equal(parseCliArgs(['--version']).version, true);
});

test('unknown flags and typos are rejected', () => {
  for (const bad of [['--dryrun'], ['--force'], ['install'], ['-x']]) {
    const res = parseCliArgs(bad);
    assert.ok(res.error, `expected an error for ${bad.join(' ')}`);
    assert.equal(Object.keys(res).length, 1);
  }
});

test('--overwrite and --no-overwrite are mutually exclusive', () => {
  assert.match(
    parseCliArgs(['--overwrite', '--no-overwrite']).error,
    /cannot be used together/
  );
});

test('usage text documents every flag', () => {
  for (const flag of [
    '--dry-run',
    '--overwrite',
    '--no-overwrite',
    '--help',
    '--version',
  ]) {
    assert.ok(USAGE.includes(flag), flag);
  }
});

test('installer: a typo exits 2 and writes nothing', async () => {
  const r = await runInstaller(['--dryrun']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Unknown option '--dryrun'/);
  assert.deepEqual(r.written, []);
});

test('installer: --help prints usage, exits 0 and writes nothing', async () => {
  const r = await runInstaller(['--help']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Usage: npx @provectus\/awos/);
  assert.deepEqual(r.written, []);
});

test('installer: --version prints the package version and writes nothing', async () => {
  const r = await runInstaller(['--version']);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), require('../../package.json').version);
  assert.deepEqual(r.written, []);
});
