/**
 * Unit tests for src/utils/json-config.js and the orchestrator preflight:
 * a malformed user config must stop the installer before it writes
 * anything, a UTF-8 BOM must be tolerated, and writes must be atomic.
 */

'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsPromises = fs.promises;
const path = require('node:path');

const {
  readJsonConfig,
  writeJsonConfigAtomic,
} = require('../../src/utils/json-config');
const { runSetup } = require('../../src/core/setup-orchestrator');
const { configureMcp } = require('../../src/services/mcp-configurator');
const {
  configureMarketplace,
} = require('../../src/services/marketplace-configurator');
const {
  makeTempDir,
  removeTempDir,
  silenced,
} = require('../helpers/temp-project');

const repoRoot = path.resolve(__dirname, '..', '..');
const createdDirs = [];
async function freshTemp() {
  const d = await makeTempDir();
  createdDirs.push(d);
  return d;
}
after(async () => {
  for (const d of createdDirs) await removeTempDir(d);
});

test('readJsonConfig: missing file → exists false, empty object', async () => {
  const dir = await freshTemp();
  const r = await readJsonConfig(path.join(dir, 'nope.json'), { label: 'x' });
  assert.deepEqual(r, { exists: false, data: {} });
});

test('readJsonConfig: tolerates a UTF-8 byte-order mark', async () => {
  const dir = await freshTemp();
  const f = path.join(dir, 'bom.json');
  await fsPromises.writeFile(f, '﻿{"mcpServers":{"a":{}}}');
  const r = await readJsonConfig(f, { label: 'bom.json' });
  assert.equal(r.exists, true);
  assert.deepEqual(r.data, { mcpServers: { a: {} } });
});

test('readJsonConfig: rejects invalid JSON, non-objects and a non-object key', async () => {
  const dir = await freshTemp();
  const cases = [
    ['{"a": 1,}', /Invalid JSON in cfg\.json/],
    ['[]', /expected a JSON object/],
    ['null', /expected a JSON object/],
    ['{"mcpServers": []}', /"mcpServers" must be an object/],
  ];
  for (const [content, re] of cases) {
    const f = path.join(dir, 'cfg.json');
    await fsPromises.writeFile(f, content);
    await assert.rejects(
      readJsonConfig(f, { label: 'cfg.json', objectKey: 'mcpServers' }),
      re,
      content
    );
  }
  const f = path.join(dir, 'ok.json');
  await fsPromises.writeFile(f, '{"mcpServers": null}');
  assert.equal(
    (await readJsonConfig(f, { label: 'ok', objectKey: 'mcpServers' })).exists,
    true
  );
});

test('writeJsonConfigAtomic: writes formatted JSON and leaves no temp file', async () => {
  const dir = await freshTemp();
  const f = path.join(dir, 'nested', 'settings.json');
  await writeJsonConfigAtomic(f, { a: 1 });
  assert.equal(await fsPromises.readFile(f, 'utf-8'), '{\n  "a": 1\n}\n');
  assert.deepEqual(await fsPromises.readdir(path.dirname(f)), [
    'settings.json',
  ]);
});

test('writeJsonConfigAtomic: removes the temp file when the rename fails', async () => {
  const dir = await freshTemp();
  const target = path.join(dir, 'is-a-dir');
  await fsPromises.mkdir(path.join(target, 'child'), { recursive: true });
  await assert.rejects(writeJsonConfigAtomic(target, { a: 1 }), 'a directory cannot be replaced by JSON');
  assert.deepEqual(await fsPromises.readdir(dir), ['is-a-dir'], 'a failed write must remove its temporary file');
});

test('writeJsonConfigAtomic: preserves the permissions of an existing config', {
  skip: process.platform === 'win32',
}, async () => {
  const dir = await freshTemp();
  const target = path.join(dir, 'settings.json');
  await fsPromises.writeFile(target, '{}', { mode: 0o600 });
  await writeJsonConfigAtomic(target, { a: 1 });
  assert.equal((await fsPromises.stat(target)).mode & 0o777, 0o600, 'an update must preserve a private config mode');
});

test('writeJsonConfigAtomic: updates the target of a relative config symlink', {
  skip: process.platform === 'win32',
}, async () => {
  const dir = await freshTemp();
  const target = path.join(dir, 'shared.json');
  const link = path.join(dir, 'settings.json');
  await fsPromises.writeFile(target, '{}', { mode: 0o600 });
  await fsPromises.symlink('shared.json', link);

  await writeJsonConfigAtomic(link, { a: 1 });

  assert.equal(await fsPromises.readlink(link), 'shared.json', 'an update must retain the relative symlink');
  assert.deepEqual(JSON.parse(await fsPromises.readFile(target, 'utf8')), { a: 1 }, 'the linked config must receive the update');
  assert.equal((await fsPromises.stat(target)).mode & 0o777, 0o600, 'the linked config must retain its mode');
});

test('writeJsonConfigAtomic: initializes a missing symlink target', {
  skip: process.platform === 'win32',
}, async () => {
  const dir = await freshTemp();
  const target = path.join(dir, 'shared.json');
  const link = path.join(dir, 'settings.json');
  await fsPromises.symlink('shared.json', link);

  await writeJsonConfigAtomic(link, { a: 1 });

  assert.equal(await fsPromises.readlink(link), 'shared.json', 'initialization must retain the config symlink');
  assert.equal((await fsPromises.stat(target)).mode & 0o777, 0o666 & ~process.umask(), 'new configs must follow the process umask');
});

test('configurators keep a BOM-prefixed file working and drop the BOM on write', async () => {
  const dir = await freshTemp();
  await fsPromises.mkdir(path.join(dir, '.claude'));
  await fsPromises.writeFile(
    path.join(dir, '.claude', 'settings.json'),
    '﻿{"permissions":{"allow":[]}}'
  );
  await fsPromises.writeFile(path.join(dir, '.mcp.json'), '﻿{}');
  await silenced(() => configureMarketplace({ workingDir: dir }));
  await silenced(() => configureMcp({ workingDir: dir }));
  const settings = await fsPromises.readFile(
    path.join(dir, '.claude', 'settings.json'),
    'utf-8'
  );
  assert.ok(!settings.startsWith('﻿'));
  assert.deepEqual(JSON.parse(settings).permissions, { allow: [] });
  assert.ok(JSON.parse(settings).extraKnownMarketplaces['awos-marketplace']);
});

test('runSetup: malformed .claude/settings.json aborts before any file is written', async () => {
  const dir = await freshTemp();
  await fsPromises.mkdir(path.join(dir, '.claude'));
  await fsPromises.writeFile(
    path.join(dir, '.claude', 'settings.json'),
    '{\n  "permissions": {},\n}\n'
  );
  await assert.rejects(
    silenced(() => runSetup({ workingDir: dir, packageRoot: repoRoot })),
    /Invalid JSON in \.claude\/settings\.json.*nothing has been changed/
  );
  assert.deepEqual((await fsPromises.readdir(dir)).sort(), ['.claude']);
  assert.deepEqual(await fsPromises.readdir(path.join(dir, '.claude')), [
    'settings.json',
  ]);
});

test('runSetup: malformed .mcp.json aborts before any file is written', async () => {
  const dir = await freshTemp();
  await fsPromises.writeFile(path.join(dir, '.mcp.json'), '{oops');
  await assert.rejects(
    silenced(() => runSetup({ workingDir: dir, packageRoot: repoRoot })),
    /Invalid JSON in \.mcp\.json/
  );
  assert.deepEqual(await fsPromises.readdir(dir), ['.mcp.json']);
});

test('runSetup: a config symlink with a missing target directory aborts before setup writes', {
  skip: process.platform === 'win32',
}, async () => {
  const dir = await freshTemp();
  const file = path.join(dir, '.mcp.json');
  await fsPromises.symlink('missing-dir/config.json', file);
  await assert.rejects(
    silenced(() => runSetup({ workingDir: dir, packageRoot: repoRoot })),
    /Invalid \.mcp\.json:.*target directory.*nothing has been changed/,
    'preflight must tell the user how to repair the dangling configuration link'
  );
  assert.deepEqual(await fsPromises.readdir(dir), ['.mcp.json'], 'preflight must leave the project untouched');
});
