import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compute } from './dependency_count.ts';
import { parsePyprojectDeps } from '../detectors/supply_chain_security.ts';
import { loadStandards, tmpDir } from '../tests/helpers.ts';

const standards = loadStandards();

// #162 — PEP-621 `dependencies = [...]` under [project] was never counted
test('#162: PEP-621 [project] dependencies, optional groups and uv groups are counted', () => {
  const t = tmpDir('dep-pep621-');
  writeFileSync(
    join(t, 'pyproject.toml'),
    [
      '[project]',
      'name = "x"',
      'dependencies = [',
      '  "fastapi>=0.110",',
      '  "httpx==0.27.0",',
      ']',
      '',
      '[project.optional-dependencies]',
      'dev = ["pytest>=8", "ruff==0.4.0"]',
      '',
      '[dependency-groups]',
      'lint = ["mypy>=1.10"]',
    ].join('\n')
  );
  const result = compute('', standards, {}, t);
  assert.equal(
    (result.value as { total_direct_deps: number }).total_direct_deps,
    5,
    'DESC-05 must count PEP-621 [project] dependencies, optional-dependencies, and [dependency-groups]'
  );
});

test('#162: Poetry python constraint is not a dependency; group tables are', () => {
  const t = tmpDir('dep-poetry-');
  writeFileSync(
    join(t, 'pyproject.toml'),
    [
      '[tool.poetry.dependencies]',
      'python = ">=3.10,<3.13"',
      'requests = "^2.31"',
      '',
      '[tool.poetry.group.dev.dependencies]',
      'pytest = "^8.0"',
    ].join('\n')
  );
  const result = compute('', standards, {}, t);
  assert.equal(
    (result.value as { total_direct_deps: number }).total_direct_deps,
    2,
    'DESC-05 must exclude Poetry python constraint and count only declared package dependencies'
  );
});

test('counts declared dependencies but ignores group references and uv resolution constraints', () => {
  const tmp = tmpDir('dep-uv-');
  const content = [
    '[dependency-groups]',
    'dev = ["pytest>=8", { include-group = "lint" }]',
    'lint = ["ruff>=0.4"]',
    '',
    '[tool.uv]',
    'dev-dependencies = ["mypy>=1.10"]',
    'constraint-dependencies = ["botocore<2"]',
    'override-dependencies = ["urllib3==2.2"]',
  ].join('\n');
  writeFileSync(join(tmp, 'pyproject.toml'), content);
  const result = compute('', standards, {}, tmp);
  assert.equal((result.value as { total_direct_deps: number }).total_direct_deps, 3, 'count actual requirements across groups');
  assert.deepEqual(parsePyprojectDeps(content), ['pytest>=8', 'ruff>=0.4', 'mypy>=1.10'], 'SCS must consume the same declared requirements');
});

test('reports a malformed pyproject and keeps dependencies from valid manifests', () => {
  const repo = tmpDir('dep-invalid-');
  const invalid = join(repo, 'pyproject.toml');
  writeFileSync(invalid, '[project]\ndependencies = [');
  const skipped = compute('', standards, {}, repo);
  assert.equal(skipped.status, 'SKIP', 'an unreadable manifest must not look like a zero count');
  assert.match(skipped.reliability.note ?? '', /invalid TOML: pyproject.toml/, 'surface the invalid input');

  const valid = join(repo, 'requirements.txt');
  writeFileSync(valid, 'requests>=2\n');
  const partial = compute('', standards, {}, repo);
  assert.deepEqual(partial.value, { total_direct_deps: 1, by_manifest: { [valid]: 1 } }, 'keep the valid manifest count');
  assert.match(partial.reliability.note ?? '', /invalid TOML: pyproject.toml/, 'explain the partial result');
});
