import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectPinnedVersions, findArrayClose, parsePyprojectDeps } from './supply_chain_security.ts';
import { tmpDir } from '../tests/helpers.ts';

// ---------------------------------------------------------------------------
// #163 — PEP-508 extras ("pkg[extra]") must not end a dependency array early
// ---------------------------------------------------------------------------

test('findArrayClose ignores brackets inside quoted strings and comments', () => {
  assert.equal(findArrayClose('["a[x]>=1", "b"]', 0), 15);
  assert.equal(findArrayClose('["a[x]>=1", # ]\n "b"]', 0), 20);
  assert.equal(findArrayClose('["a[x]>=1",', 0), -1);
  assert.equal(findArrayClose("['lit]eral']", 0), 11);
});

test('parsePyprojectDeps: multi-line array whose entries use extras', () => {
  const deps = parsePyprojectDeps(
    [
      '[project]',
      'name = "x"',
      'dependencies = [',
      '  "requests[security]>=2.0",',
      '  "boto3==1.34.0",',
      '  "flask==3.0.0",',
      '  "pydantic==2.7.0",',
      ']',
    ].join('\n')
  );
  assert.deepEqual(deps, [
    'requests[security]>=2.0',
    'boto3==1.34.0',
    'flask==3.0.0',
    'pydantic==2.7.0',
  ]);
});

test('parsePyprojectDeps: first line carries extras but the array continues', () => {
  const deps = parsePyprojectDeps(
    [
      '[project]',
      'dependencies = ["uvicorn[standard]>=0.30",',
      '  "fastapi==0.111.0",',
      '  "httpx==0.27.0",',
      ']',
      '[project.optional-dependencies]',
      'dev = ["pytest[cov]==8.2.0", "ruff==0.4.0"]',
    ].join('\n')
  );
  assert.deepEqual(deps, [
    'uvicorn[standard]>=0.30',
    'fastapi==0.111.0',
    'httpx==0.27.0',
    'pytest[cov]==8.2.0',
    'ruff==0.4.0',
  ]);
});

test('parsePyprojectDeps: comments inside a multi-line array are not entries', () => {
  const deps = parsePyprojectDeps(
    [
      '[project]',
      'dependencies = [',
      '  "a==1.0",  # pinned, see ADR-7',
      '  # "commented-out>=1",',
      '  "b==2.0",',
      ']',
    ].join('\n')
  );
  assert.deepEqual(deps, ['a==1.0', 'b==2.0']);
});

test('SCS-03: extras no longer hide pinned deps (1/4 ranged → WARN, not FAIL)', () => {
  const t = tmpDir('scs-');
  writeFileSync(
    join(t, 'pyproject.toml'),
    [
      '[project]',
      'name = "x"',
      'dependencies = [',
      '  "requests[security]>=2.0",',
      '  "boto3==1.34.0",',
      '  "flask==3.0.0",',
      '  "pydantic==2.7.0",',
      ']',
    ].join('\n')
  );
  const r = detectPinnedVersions(t);
  assert.equal(r.status, 'WARN');
  assert.ok(r.evidence.some((e) => e.includes('1/4')));
});
