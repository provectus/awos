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
  assert.deepEqual(
    parseCliArgs([]),
    {
      help: false,
      version: false,
      dryRun: false,
      forceOverwrite: false,
      forcePreserve: false,
    },
    'the installer must leave all options disabled by default'
  );
});

test('known flags map to options', () => {
  const a = parseCliArgs(['--dry-run', '--no-overwrite']);
  assert.equal(a.dryRun, true, '--dry-run must set dryRun');
  assert.equal(a.forcePreserve, true, '--no-overwrite must preserve files');
  assert.equal(a.forceOverwrite, false, '--no-overwrite must not enable overwrite');
  assert.equal(parseCliArgs(['--overwrite']).forceOverwrite, true, '--overwrite must enable overwrite');
  assert.equal(parseCliArgs(['-h']).help, true, '-h must enable help');
  assert.equal(parseCliArgs(['--version']).version, true, '--version must enable the version response');
});

test('unknown flags and typos are rejected', () => {
  for (const bad of [['--dryrun'], ['--force'], ['install'], ['-x']]) {
    const res = parseCliArgs(bad);
    assert.ok(res.error, `expected an error for ${bad.join(' ')}`);
    assert.deepEqual(Object.keys(res), ['error'], 'a rejected option must return only an error');
  }
});

test('--overwrite and --no-overwrite are mutually exclusive', () => {
  assert.match(
    parseCliArgs(['--overwrite', '--no-overwrite']).error,
    /cannot be used together/,
    'conflicting flags must explain the conflict'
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
    assert.ok(USAGE.includes(flag), `the usage message must document ${flag}`);
  }
});

test('installer: a typo exits 2 and writes nothing', async () => {
  const r = await runInstaller(['--dryrun']);
  assert.equal(r.status, 2, 'unknown options must return the usage error exit status');
  assert.match(r.stderr, /Unknown option '--dryrun'/, 'stderr must identify the unknown option');
  assert.deepEqual(r.written, [], 'invalid options must not create files');
});

test('installer: --help prints usage, exits 0 and writes nothing', async () => {
  const r = await runInstaller(['--help']);
  assert.equal(r.status, 0, '--help must exit successfully');
  assert.match(r.stdout, /Usage: npx @provectus\/awos/, '--help must print the usage message');
  assert.deepEqual(r.written, [], '--help must not create files');
});

test('installer: --version prints the package version and writes nothing', async () => {
  const r = await runInstaller(['--version']);
  assert.equal(r.status, 0, '--version must exit successfully');
  assert.equal(r.stdout.trim(), require('../../package.json').version, '--version must print the package version');
  assert.deepEqual(r.written, [], '--version must not create files');
});
