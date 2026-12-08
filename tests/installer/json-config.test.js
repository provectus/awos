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
  await assert.rejects(writeJsonConfigAtomic(target, { a: 1 }));
  assert.equal(fs.existsSync(`${target}.awos-tmp`), false);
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
