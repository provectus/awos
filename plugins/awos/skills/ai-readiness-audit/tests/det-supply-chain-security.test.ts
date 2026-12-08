import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  detectScsLockfiles,
  detectLockfileIntegrity,
  detectPinnedVersions,
  detectScsQuarantineAge,
  detectDependencyAutomationReview,
  detectVulnerabilityScanning,
  detectDependencyOverrides,
  detectDependencyAttackSurface,
  DETECTORS,
  findArrayClose,
  parsePyprojectDeps,
} from '../detectors/supply_chain_security.ts';
import { tmpDir } from './helpers.ts';

function tmp(): string {
  return tmpDir('scs-');
}

// ---------------------------------------------------------------------------
// detectScsLockfiles (2900 — SCS-01)
// ---------------------------------------------------------------------------

test('SCS-01: pnpm-lock.yaml is PASS', () => {
  const t = tmp();
  writeFileSync(join(t, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  const r = detectScsLockfiles(t);
  assert.equal(r.status, 'PASS');
  assert.equal(r.method, 'detected');
  assert.ok(r.evidence.some((e) => e.includes('pnpm-lock.yaml')));
});

test('SCS-01: poetry.lock is PASS', () => {
  const t = tmp();
  writeFileSync(join(t, 'poetry.lock'), '[[package]]\nname = "requests"\n');
  const r = detectScsLockfiles(t);
  assert.equal(r.status, 'PASS');
});

test('SCS-01: no lockfile is FAIL', () => {
  const t = tmp();
  writeFileSync(join(t, 'main.py'), 'print(1)\n');
  const r = detectScsLockfiles(t);
  assert.equal(r.status, 'FAIL');
});

test('SCS-01: go.sum is PASS', () => {
  const t = tmp();
  writeFileSync(join(t, 'go.sum'), 'github.com/pkg/errors v0.9.1 h1:xyz...\n');
  const r = detectScsLockfiles(t);
  assert.equal(r.status, 'PASS');
});

// ---------------------------------------------------------------------------
// detectLockfileIntegrity (2901 — SCS-02)
// ---------------------------------------------------------------------------

test('SCS-02: package-lock.json with integrity hashes is PASS', () => {
  const t = tmp();
  writeFileSync(
    join(t, 'package-lock.json'),
    JSON.stringify({
      lockfileVersion: 3,
      packages: {
        'node_modules/lodash': {
          version: '4.17.21',
          integrity: 'sha512-abc123==',
        },
      },
    })
  );
  const r = detectLockfileIntegrity(t);
  assert.equal(r.status, 'PASS');
  assert.equal(r.method, 'detected');
});

test('SCS-02: poetry.lock with hash entries is PASS', () => {
  const t = tmp();
  writeFileSync(
    join(t, 'poetry.lock'),
    '[[package]]\nname = "requests"\nversion = "2.31.0"\nhash = "sha256:abcdef1234567890"\n'
  );
  const r = detectLockfileIntegrity(t);
  assert.equal(r.status, 'PASS');
});

test('SCS-02: go.sum with h1: hashes is PASS', () => {
  const t = tmp();
  writeFileSync(
    join(t, 'go.sum'),
    'github.com/pkg/errors v0.9.1 h1:FEBLx1zS214owpjy7qsBeixbURkuhQAwrK5UwLGTwt8=\n'
  );
  const r = detectLockfileIntegrity(t);
  assert.equal(r.status, 'PASS');
});

test('SCS-02: no lockfiles returns SKIP', () => {
  const t = tmp();
  writeFileSync(join(t, 'main.py'), 'print(1)\n');
  const r = detectLockfileIntegrity(t);
  assert.equal(r.status, 'SKIP');
});

test('SCS-02: pnpm-lock.yaml with integrity hashes is PASS', () => {
  const t = tmp();
  writeFileSync(
    join(t, 'pnpm-lock.yaml'),
    'lockfileVersion: "9.0"\npackages:\n  lodash@4.17.21:\n    integrity: sha512-v2kDEe57lecTulaDIuNTPy3Ry4gLGJ6Z1O3vE1krgXZNrsQ+LFTGHVxVjcXPs17LhbZbet2yk9AX6i/Zo1bw==\n'
  );
  const r = detectLockfileIntegrity(t);
  assert.equal(r.status, 'PASS');
});

// ---------------------------------------------------------------------------
// detectPinnedVersions (2902 — SCS-03)
// ---------------------------------------------------------------------------

test('SCS-03: package.json with all exact versions is PASS', () => {
  const t = tmp();
  writeFileSync(
    join(t, 'package.json'),
    JSON.stringify({
      dependencies: { lodash: '4.17.21', express: '4.18.2' },
      devDependencies: { typescript: '5.3.3' },
    })
  );
  const r = detectPinnedVersions(t);
  assert.equal(r.status, 'PASS');
  assert.equal(r.method, 'detected');
});

test('SCS-03: package.json with >30% caret ranges is FAIL', () => {
  const t = tmp();
  writeFileSync(
    join(t, 'package.json'),
    JSON.stringify({
      dependencies: {
        lodash: '^4.17.21',
        express: '^4.18.2',
        axios: '^1.6.0',
        react: '^18.2.0',
      },
      devDependencies: { typescript: '5.3.3' },
    })
  );
  const r = detectPinnedVersions(t);
  // 4/5 = 80% ranged → FAIL
  assert.equal(r.status, 'FAIL');
});

test('SCS-03: requirements.txt with == pinning is PASS', () => {
  const t = tmp();
  writeFileSync(
    join(t, 'requirements.txt'),
    'requests==2.31.0\nboto3==1.34.0\npydantic==2.5.0\n'
  );
  const r = detectPinnedVersions(t);
  assert.equal(r.status, 'PASS');
});

test('SCS-03: requirements.txt with >= ranges is FAIL or WARN', () => {
  const t = tmp();
  writeFileSync(
    join(t, 'requirements.txt'),
    'requests>=2.0.0\nboto3>=1.0.0\nflask>=2.0\n'
  );
  const r = detectPinnedVersions(t);
  // 3/3 = 100% ranged → FAIL
  assert.equal(r.status, 'FAIL');
});

test('SCS-03: pinned pyproject spec with an environment marker still counts as pinned', () => {
  const t = tmp();
  // Regression: a capture-group-less .replace(..., '$1') used to turn any
  // PEP-508 spec with an env marker into the literal string "$1", counting
  // it as unpinned.
  writeFileSync(
    join(t, 'pyproject.toml'),
    '[project]\nname = "demo"\ndependencies = [\n  \'requests==2.0; python_version<"3.9"\',\n  "boto3==1.34.0",\n  "pydantic==2.5.0",\n]\n'
  );
  const r = detectPinnedVersions(t);
  assert.equal(
    r.status,
    'PASS',
    `env-marker spec requests==2.0; python_version<"3.9" must count as pinned; got ${r.status}`
  );
});

test('SCS-03: no package manifests returns SKIP', () => {
  const t = tmp();
  writeFileSync(join(t, 'main.go'), 'package main\n');
  const r = detectPinnedVersions(t);
  assert.equal(r.status, 'SKIP');
});

// ---------------------------------------------------------------------------
// detectScsQuarantineAge (2903 — SCS-04)
// ---------------------------------------------------------------------------

test('SCS-04: always returns SKIP with explanation (offline check)', () => {
  const t = tmp();
  const r = detectScsQuarantineAge(t);
  assert.equal(r.status, 'SKIP');
  assert.equal(r.method, 'computed');
  assert.ok(
    r.evidence.some((e) => /registry|offline|non-deterministic/i.test(e)),
    'evidence should explain why check is skipped'
  );
});

// ---------------------------------------------------------------------------
// detectDependencyAutomationReview (2904 — SCS-05)
// ---------------------------------------------------------------------------

test('SCS-05: dependabot.yml present without automerge is PASS', () => {
  const t = tmp();
  mkdirSync(join(t, '.github'), { recursive: true });
  writeFileSync(
    join(t, '.github', 'dependabot.yml'),
    'version: 2\nupdates:\n  - package-ecosystem: "npm"\n    directory: "/"\n    schedule:\n      interval: "weekly"\n'
  );
  const r = detectDependencyAutomationReview(t);
  assert.equal(r.status, 'PASS');
  assert.equal(r.method, 'detected');
});

test('SCS-05: renovate.json present is PASS', () => {
  const t = tmp();
  writeFileSync(join(t, 'renovate.json'), '{"$schema": "renovate"}\n');
  const r = detectDependencyAutomationReview(t);
  assert.equal(r.status, 'PASS');
});

test('SCS-05: no automation config is FAIL', () => {
  const t = tmp();
  writeFileSync(join(t, 'package.json'), '{"name": "app"}\n');
  const r = detectDependencyAutomationReview(t);
  assert.equal(r.status, 'FAIL');
});

test('SCS-05: dependabot with automerge: true is WARN', () => {
  const t = tmp();
  mkdirSync(join(t, '.github'), { recursive: true });
  writeFileSync(
    join(t, '.github', 'dependabot.yml'),
    'version: 2\nautomerge: true\nupdates:\n  - package-ecosystem: "npm"\n'
  );
  const r = detectDependencyAutomationReview(t);
  assert.equal(r.status, 'WARN');
});

// An automation config that exists but cannot be read tells us nothing about
// automerge. It used to be counted into the PASS and folded into the claim
// "configured without automerge enabled" — a conclusion about a file that was
// never opened. A directory at the config path is the portable way to make
// readTextSafe return null (readFileSync throws EISDIR, which it swallows).

test('SCS-05: a config that cannot be read is not reported as automerge-disabled', () => {
  const t = tmp();
  mkdirSync(join(t, '.github'), { recursive: true });
  // Readable config, no automerge...
  writeFileSync(
    join(t, '.github', 'dependabot.yml'),
    'version: 2\nupdates:\n  - package-ecosystem: "npm"\n'
  );
  // ...alongside one that cannot be opened.
  mkdirSync(join(t, 'renovate.json'), { recursive: true });

  const r = detectDependencyAutomationReview(t);
  assert.equal(r.status, 'PASS');
  const evidence = r.evidence.join('\n');
  assert.match(
    evidence,
    /no `automerge: true` pattern was found in the config file\(s\) read/,
    `PASS evidence must scope the finding to the files actually read; got ${JSON.stringify(r.evidence)}`
  );
  assert.match(
    evidence,
    /unreadable config \(not inspected\): renovate\.json/,
    `the unreadable config must be surfaced, not silently dropped; got ${JSON.stringify(r.evidence)}`
  );
});

test('SCS-05: when no config can be read at all, automerge is unknown (WARN)', () => {
  const t = tmp();
  mkdirSync(join(t, '.github', 'dependabot.yml'), { recursive: true });

  const r = detectDependencyAutomationReview(t);
  assert.equal(
    r.status,
    'WARN',
    'a config present but wholly unreadable leaves automerge unknown — it must not pass as disabled'
  );
  assert.match(r.evidence.join('\n'), /automerge state unknown/);
});

// ---------------------------------------------------------------------------
// detectVulnerabilityScanning (2905 — SCS-06)
// ---------------------------------------------------------------------------

test('SCS-06: CI workflow with trivy is PASS', () => {
  const t = tmp();
  mkdirSync(join(t, '.github', 'workflows'), { recursive: true });
  writeFileSync(
    join(t, '.github', 'workflows', 'security.yml'),
    'name: Security\njobs:\n  scan:\n    steps:\n      - uses: aquasecurity/trivy-action@master\n'
  );
  const r = detectVulnerabilityScanning(t);
  assert.equal(r.status, 'PASS');
  assert.equal(r.method, 'detected');
});

test('SCS-06: CI workflow with pip-audit is PASS', () => {
  const t = tmp();
  mkdirSync(join(t, '.github', 'workflows'), { recursive: true });
  writeFileSync(
    join(t, '.github', 'workflows', 'ci.yml'),
    'name: CI\njobs:\n  lint:\n    steps:\n      - run: pip-audit -r requirements.txt\n'
  );
  const r = detectVulnerabilityScanning(t);
  assert.equal(r.status, 'PASS');
});

test('SCS-06: CI workflow with snyk is PASS', () => {
  const t = tmp();
  mkdirSync(join(t, '.github', 'workflows'), { recursive: true });
  writeFileSync(
    join(t, '.github', 'workflows', 'ci.yml'),
    'steps:\n  - name: Snyk\n    run: snyk test\n'
  );
  const r = detectVulnerabilityScanning(t);
  assert.equal(r.status, 'PASS');
});

test('SCS-06: dependabot.yml with package-ecosystem signals Dependabot security-updates', () => {
  const t = tmp();
  mkdirSync(join(t, '.github'), { recursive: true });
  writeFileSync(
    join(t, '.github', 'dependabot.yml'),
    'version: 2\nupdates:\n  - package-ecosystem: "npm"\n'
  );
  const r = detectVulnerabilityScanning(t);
  assert.equal(r.status, 'PASS');
  assert.ok(r.evidence.some((e) => /dependabot/i.test(e)));
});

test('SCS-06: no CI workflows is FAIL', () => {
  const t = tmp();
  writeFileSync(join(t, 'Makefile'), 'test:\n\tpython -m pytest\n');
  const r = detectVulnerabilityScanning(t);
  assert.equal(r.status, 'FAIL');
});

// ---------------------------------------------------------------------------
// detectDependencyOverrides (2906 — SCS-07)
// ---------------------------------------------------------------------------

test('SCS-07: package.json without overrides is PASS', () => {
  const t = tmp();
  writeFileSync(
    join(t, 'package.json'),
    JSON.stringify({ dependencies: { lodash: '4.17.21' } })
  );
  const r = detectDependencyOverrides(t);
  assert.equal(r.status, 'PASS');
  assert.equal(r.method, 'detected');
});

test('SCS-07: package.json with overrides key is WARN', () => {
  const t = tmp();
  writeFileSync(
    join(t, 'package.json'),
    JSON.stringify({
      dependencies: { lodash: '4.17.21' },
      overrides: { minimist: '1.2.8' },
    })
  );
  const r = detectDependencyOverrides(t);
  assert.equal(r.status, 'WARN');
  assert.ok(r.evidence.some((e) => e.includes('overrides')));
});

test('SCS-07: package.json with resolutions key is WARN', () => {
  const t = tmp();
  writeFileSync(
    join(t, 'package.json'),
    JSON.stringify({
      resolutions: { 'lodash/minimist': '1.2.8' },
    })
  );
  const r = detectDependencyOverrides(t);
  assert.equal(r.status, 'WARN');
});

test('SCS-07: Cargo.toml with [patch.crates-io] is WARN', () => {
  const t = tmp();
  writeFileSync(
    join(t, 'Cargo.toml'),
    '[package]\nname = "myapp"\nversion = "0.1.0"\n\n[patch.crates-io]\nserde = { git = "https://github.com/serde-rs/serde" }\n'
  );
  const r = detectDependencyOverrides(t);
  assert.equal(r.status, 'WARN');
  assert.ok(r.evidence.some((e) => e.includes('patch')));
});

test('SCS-07: no manifests is PASS (no overrides found)', () => {
  const t = tmp();
  writeFileSync(join(t, 'main.py'), 'print(1)\n');
  const r = detectDependencyOverrides(t);
  assert.equal(r.status, 'PASS');
});

// ---------------------------------------------------------------------------
// detectDependencyAttackSurface (2907 — SCS-08)
// ---------------------------------------------------------------------------

test('SCS-08: small package.json dep count is PASS', () => {
  const t = tmp();
  writeFileSync(
    join(t, 'package.json'),
    JSON.stringify({
      dependencies: { lodash: '4.17.21', express: '4.18.2' },
      devDependencies: { typescript: '5.3.3' },
    })
  );
  const r = detectDependencyAttackSurface(t);
  assert.equal(r.status, 'PASS');
  assert.equal(r.method, 'computed');
  assert.equal(r.value, 3);
});

test('SCS-08: requirements.txt with few deps is PASS', () => {
  const t = tmp();
  writeFileSync(
    join(t, 'requirements.txt'),
    'requests==2.31.0\nboto3==1.34.0\n'
  );
  const r = detectDependencyAttackSurface(t);
  assert.equal(r.status, 'PASS');
  assert.equal(r.value, 2);
});

test('SCS-08: no manifests returns SKIP', () => {
  const t = tmp();
  writeFileSync(join(t, 'main.go'), 'package main\n');
  const r = detectDependencyAttackSurface(t);
  assert.equal(r.status, 'SKIP');
  assert.equal(r.method, 'computed');
});

test('SCS-08: 101-200 direct deps is WARN', () => {
  const t = tmp();
  // Build requirements.txt with 120 entries
  const lines = Array.from(
    { length: 120 },
    (_, i) => `package${i}==1.0.0`
  ).join('\n');
  writeFileSync(join(t, 'requirements.txt'), lines + '\n');
  const r = detectDependencyAttackSurface(t);
  assert.equal(r.status, 'WARN');
  assert.equal(r.value, 120);
});

test('SCS-08: >200 direct deps is FAIL', () => {
  const t = tmp();
  const lines = Array.from(
    { length: 210 },
    (_, i) => `package${i}==1.0.0`
  ).join('\n');
  writeFileSync(join(t, 'requirements.txt'), lines + '\n');
  const r = detectDependencyAttackSurface(t);
  assert.equal(r.status, 'FAIL');
  assert.equal(r.value, 210);
});

// ---------------------------------------------------------------------------
// uv / PEP-621 pyproject.toml recognition
// ---------------------------------------------------------------------------

test('SCS-01: uv.lock is recognised as a lockfile (PASS)', () => {
  const t = tmp();
  writeFileSync(join(t, 'uv.lock'), 'version = 1\n');
  const r = detectScsLockfiles(t);
  assert.equal(r.status, 'PASS');
  assert.ok(r.evidence.some((e) => e.includes('uv.lock')));
});

test('SCS-02: uv.lock with sha256 hashes is PASS', () => {
  const t = tmp();
  writeFileSync(
    join(t, 'uv.lock'),
    'version = 1\n[[package]]\nname = "requests"\nhash = "sha256:abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890"\n'
  );
  const r = detectLockfileIntegrity(t);
  assert.equal(r.status, 'PASS');
  assert.equal(r.method, 'detected');
});

test('SCS-03: pyproject.toml [project] with >= deps is FAIL (not SKIP)', () => {
  // 3 ranged out of 4 total = 75% → FAIL
  const t = tmp();
  writeFileSync(
    join(t, 'pyproject.toml'),
    [
      '[project]',
      'name = "myapp"',
      'version = "1.0.0"',
      'dependencies = [',
      '    "requests>=2.28.0",',
      '    "boto3>=1.26.0",',
      '    "pydantic>=2.0",',
      '    "click==8.1.7",',
      ']',
    ].join('\n') + '\n'
  );
  writeFileSync(join(t, 'uv.lock'), 'version = 1\n');
  const r = detectPinnedVersions(t);
  // Must not be SKIP — pyproject.toml was found
  assert.notEqual(r.status, 'SKIP', 'expected non-SKIP for pyproject.toml');
  assert.equal(r.status, 'FAIL', 'expected FAIL: 75% ranged deps');
  assert.equal(r.method, 'detected');
});

test('SCS-03: pyproject.toml [project] with all == pinned is PASS', () => {
  const t = tmp();
  writeFileSync(
    join(t, 'pyproject.toml'),
    [
      '[project]',
      'name = "myapp"',
      'version = "1.0.0"',
      'dependencies = ["requests==2.31.0", "boto3==1.34.0", "click==8.1.7"]',
    ].join('\n') + '\n'
  );
  const r = detectPinnedVersions(t);
  assert.notEqual(r.status, 'SKIP');
  assert.equal(r.status, 'PASS');
});

test('SCS-03: pyproject.toml with optional-dependencies also counted', () => {
  // 2 ranged (>=) out of 3 total = 67% → FAIL
  const t = tmp();
  writeFileSync(
    join(t, 'pyproject.toml'),
    [
      '[project]',
      'name = "myapp"',
      'version = "1.0.0"',
      'dependencies = ["click==8.1.7"]',
      '',
      '[project.optional-dependencies]',
      'dev = ["pytest>=7.0", "ruff>=0.1"]',
    ].join('\n') + '\n'
  );
  const r = detectPinnedVersions(t);
  assert.notEqual(r.status, 'SKIP');
  assert.equal(r.status, 'FAIL');
});

test('SCS-08: pyproject.toml [project] dependencies counted (not SKIP)', () => {
  // 4 direct deps — should be PASS (≤ 100)
  const t = tmp();
  writeFileSync(
    join(t, 'pyproject.toml'),
    [
      '[project]',
      'name = "myapp"',
      'version = "1.0.0"',
      'dependencies = [',
      '    "requests>=2.28.0",',
      '    "boto3==1.26.0",',
      '    "pydantic>=2.0",',
      '    "click==8.1.7",',
      ']',
    ].join('\n') + '\n'
  );
  writeFileSync(join(t, 'uv.lock'), 'version = 1\n');
  const r = detectDependencyAttackSurface(t);
  assert.notEqual(r.status, 'SKIP', 'pyproject.toml should be counted');
  assert.equal(r.status, 'PASS');
  assert.equal(r.value, 4);
});

test('SCS-08: pyproject.toml with dependency-groups counted', () => {
  // 2 main + 2 dev = 4 total → PASS
  const t = tmp();
  writeFileSync(
    join(t, 'pyproject.toml'),
    [
      '[project]',
      'name = "myapp"',
      'version = "1.0.0"',
      'dependencies = ["requests>=2.28.0", "boto3==1.26.0"]',
      '',
      '[dependency-groups]',
      'dev = ["pytest>=7.0", "ruff>=0.1"]',
    ].join('\n') + '\n'
  );
  const r = detectDependencyAttackSurface(t);
  assert.notEqual(r.status, 'SKIP');
  assert.equal(r.status, 'PASS');
  assert.equal(r.value, 4);
});

// ---------------------------------------------------------------------------
// DETECTORS map
// ---------------------------------------------------------------------------

test('DETECTORS map contains codes 2900–2907', () => {
  for (const code of [2900, 2901, 2902, 2903, 2904, 2905, 2906, 2907]) {
    assert.ok(code in DETECTORS, `DETECTORS must include ${code}`);
  }
});

test('DETECTORS[2900] dispatches to detectScsLockfiles', () => {
  const t = tmp();
  writeFileSync(join(t, 'yarn.lock'), '# yarn.lock v1\n');
  const direct = detectScsLockfiles(t);
  const viaMap = DETECTORS[2900](t);
  assert.equal(viaMap.status, direct.status);
});

test('DETECTORS[2903] always returns SKIP (quarantine-age)', () => {
  const t = tmp();
  const r = DETECTORS[2903](t);
  assert.equal(r.status, 'SKIP');
  assert.equal(r.method, 'computed');
});

test('DETECTORS[2907] dispatches to detectDependencyAttackSurface', () => {
  const t = tmp();
  writeFileSync(
    join(t, 'package.json'),
    JSON.stringify({ dependencies: { a: '1.0.0', b: '2.0.0' } })
  );
  const r = DETECTORS[2907](t);
  assert.equal(r.status, 'PASS');
  assert.equal(r.method, 'computed');
});

// ---------------------------------------------------------------------------
// Verdict-threshold params (standards.toml pass_at/warn_at/fail_at)
// ---------------------------------------------------------------------------

test('SCS-03: fail_at/warn_at params are honored — 20% ranged deps flips WARN→FAIL and WARN→PASS', () => {
  const t = tmp();
  // 2 of 10 dependencies use open-ended ranges → ratio 0.2.
  const deps: Record<string, string> = {};
  for (let i = 0; i < 8; i++) deps[`pinned-${i}`] = '1.0.0';
  deps['ranged-a'] = '^2.0.0';
  deps['ranged-b'] = '~3.1.0';
  writeFileSync(
    join(t, 'package.json'),
    JSON.stringify({ dependencies: deps })
  );
  // Default steps (lower-is-better): 0.2 is >= warn_at (0.1) but < fail_at (0.3) → WARN
  assert.equal(
    detectPinnedVersions(t).status,
    'WARN',
    '0.2 ranged ratio must be WARN under default fail_at 0.3 / warn_at 0.1'
  );
  assert.equal(
    detectPinnedVersions(t, { fail_at: 0.2 }).status,
    'FAIL',
    'fail_at param must be honored: lowering fail_at to 0.2 must flip to FAIL'
  );
  assert.equal(
    detectPinnedVersions(t, { warn_at: 0.25 }).status,
    'PASS',
    'warn_at param must be honored: raising warn_at to 0.25 must flip to PASS'
  );
});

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
  const t = tmp();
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
