import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compute } from './dependency_count.ts';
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
    5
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
    2
  );
});

test('counts declared dependencies but ignores group references and uv resolution constraints', () => {
  const tmp = tmpDir('dep-uv-');
  writeFileSync(
    join(tmp, 'pyproject.toml'),
    [
      '[dependency-groups]',
      'dev = ["pytest>=8", { include-group = "lint" }]',
      'lint = ["ruff>=0.4"]',
      '',
      '[tool.uv]',
      'dev-dependencies = ["mypy>=1.10"]',
      'constraint-dependencies = ["botocore<2"]',
      'override-dependencies = ["urllib3==2.2"]',
    ].join('\n')
  );
  const result = compute('', standards, {}, tmp);
  assert.equal((result.value as { total_direct_deps: number }).total_direct_deps, 3);
});
