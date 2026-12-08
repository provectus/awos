'use strict';

// Contract tests for scripts/render-spec.mjs, the deterministic spec renderer
// /awos:spec runs as its last step: criteria are extracted verbatim from the
// markdown, counts are computed not authored, the view-model only layers on
// top, and a missing view-model degrades to a generic render instead of
// failing.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = path.join(__dirname, '..');
const script = path.join(repoRoot, 'scripts', 'render-spec.mjs');

const SAMPLE_MD = `# Functional Specification: CSV Export

- **Topic:** Export reports as CSV
- **Status:** Draft
- **Author:** Test Author

---

## 1. Overview and Rationale (The "Why")

Users need their report data outside the app.

---

## 2. Functional Requirements (The "What")

### 2.1. Export button on every report

- The report screen offers an **Export as CSV** action.
  - **Acceptance Criteria:**
    - [x] Given a report is open, when the user taps Export as CSV, then a file
      containing the visible rows downloads.
    - [ ] When the export fails, then the user sees: "Export failed. Try again."

---

## 3. Scope and Boundaries

### In-Scope

- CSV export of visible report rows

### Out-of-Scope

- Scheduled exports
`;

const SAMPLE_VM = {
  at_a_glance: ['One-tap CSV export from any report.'],
  decisions: [
    {
      decision: 'Export format',
      choice: 'CSV only for now',
      why: 'Simplest format every spreadsheet opens.',
      sources: ['interview'],
    },
  ],
  findings: {
    web: [
      {
        text: 'Competitors offer CSV as the default export.',
        impact: 'Confirmed CSV-first in 2.1.',
        anchor: '#r21',
      },
    ],
    kb: [],
    kb_note: 'No knowledge base configured.',
  },
  requirements: [
    {
      match: '2.1',
      one_liner: 'Every report can be exported with one tap.',
      sources: ['interview', 'web'],
      criteria_names: ['Happy path downloads a file', 'Failure names itself'],
    },
  ],
};

// The shape templates/functional-spec-template.md actually produces:
// requirements as flat bullets with a nested **Acceptance Criteria:** checklist,
// no ### subsections. (SAMPLE_MD above uses per-requirement subsections — both
// shapes are real, and the renderer must not lose either.)
const TEMPLATE_SHAPED_MD = `# Functional Specification: Password Reset

- **Topic:** Let users reset passwords
- **Status:** Draft

---

## 1. Overview and Rationale (The "Why")

Locked-out users need a self-service way back in.

---

## 2. Functional Requirements (The "What")

- **As a** user, **I want to** reset my password, **so that** I can regain access.
  - **Acceptance Criteria:**
    - [x] When I click "Forgot Password", then I am taken to a page to enter my email.
    - [ ] When I submit my email, then I receive a reset link.

---

## 3. Scope and Boundaries

### In-Scope

- Email-based reset

### Out-of-Scope

- SMS reset
`;

function renderInTemp(
  vm,
  {
    artifact = false,
    md = SAMPLE_MD,
    artifactPath = null,
    expectFailure = false,
  } = {}
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-spec-'));
  fs.writeFileSync(path.join(dir, 'functional-spec.md'), md);
  const args = [script, dir];
  if (vm !== undefined) {
    const vmPath = path.join(dir, 'vm.json');
    fs.writeFileSync(vmPath, JSON.stringify(vm));
    args.push(vmPath);
  }
  const fragmentPath = artifactPath
    ? path.join(dir, artifactPath)
    : path.join(dir, 'fragment.html');
  if (artifact) args.push('--artifact', fragmentPath);
  const run = spawnSync(process.execPath, args, { encoding: 'utf8' });
  if (expectFailure) {
    fs.rmSync(dir, { recursive: true, force: true });
    return { status: run.status, stderr: run.stderr };
  }
  assert.strictEqual(
    run.status,
    0,
    `renderer must exit 0 for a well-formed spec; stderr: ${run.stderr}`
  );
  const html = fs.readFileSync(path.join(dir, 'functional-spec.html'), 'utf8');
  const fragment = artifact ? fs.readFileSync(fragmentPath, 'utf8') : null;
  fs.rmSync(dir, { recursive: true, force: true });
  return { html, fragment };
}

test("renderer keeps requirements written in the template's flat-bullet shape (no ### subsections)", () => {
  const { html } = renderInTemp(SAMPLE_VM, { md: TEMPLATE_SHAPED_MD });
  assert.ok(
    html.includes('<h2>Requirements</h2>'),
    'a requirements section without subsections must still reach the reader — dropping it entirely is the bug this test pins'
  );
  assert.ok(
    html.includes('reset my password'),
    'the flat-bullet requirement statement must appear in the page'
  );
  assert.ok(
    html.includes('I am taken to a page to enter my email') &&
      html.includes('I receive a reset link'),
    'both acceptance criteria of a flat-bullet requirement must appear in the page'
  );
  assert.ok(
    html.includes('1 of 2 criteria verified') &&
      html.includes('Acceptance criteria — 2 (1 verified)'),
    'the status-bar count and the rendered criteria list must describe the same criteria — the page must never count criteria it does not show'
  );
  // The content half above is not enough: a section can render as plain text
  // and still satisfy it while losing every view-model layer.
  assert.ok(
    html.includes('class="req"'),
    'a flat-bullet requirement must become a requirement card — the view-model enrichment below only attaches to cards'
  );
  assert.ok(
    html.includes('Every report can be exported with one tap.'),
    'the one-liner must reach a flat-bullet requirement, matched by its positional number (2.1)'
  );
  assert.ok(
    html.includes('Happy path downloads a file') &&
      html.includes('Failure names itself'),
    "criteria micro-names must label a flat-bullet requirement's criteria"
  );
  assert.ok(
    html.includes('>Interview<') && html.includes('>Web<'),
    'provenance badges must reach a flat-bullet requirement — the badge is what a reviewer reads to weigh the evidence'
  );
  assert.ok(
    html.includes('href="#r21"'),
    'a finding anchored to #r21 must link, which requires the flat-bullet requirement to have been registered as a known anchor'
  );
});

test('renderer extracts criteria verbatim from the markdown and computes verification counts', () => {
  const { html } = renderInTemp(SAMPLE_VM);
  assert.ok(
    html.includes('Export failed. Try again.'),
    'criterion text must be carried into the page verbatim — the renderer composes, it never rewrites contract text'
  );
  assert.ok(
    html.includes('1 of 2 criteria verified'),
    'verification progress must be computed from the markdown checkboxes ([x] vs [ ]), not taken from the view-model'
  );
  assert.ok(
    html.includes('Acceptance criteria — 2 (1 verified)'),
    'per-requirement criteria counts must reflect the checkbox states in the markdown'
  );
});

test('renderer layers the view-model on top: one-liners, decisions, findings with anchors, criteria names', () => {
  const { html } = renderInTemp(SAMPLE_VM);
  assert.ok(
    html.includes('Every report can be exported with one tap.'),
    'the requirement one-liner from the view-model must appear on the requirement card'
  );
  assert.ok(
    html.includes('CSV only for now'),
    'decision rows from the view-model must render in the Decisions table'
  );
  assert.ok(
    html.includes('href="#r21"'),
    'a finding whose anchor matches a rendered requirement must link to it'
  );
  assert.ok(
    html.includes('Happy path downloads a file') &&
      html.includes('Failure names itself'),
    'every criteria micro-name from the view-model must label a criterion'
  );
  assert.ok(
    html.indexOf('Happy path downloads a file') <
      html.indexOf('Failure names itself'),
    'criteria micro-names must appear in view-model order — a reversal or off-by-one would mislabel every criterion'
  );
  assert.ok(
    html.includes('No knowledge base configured.'),
    'an empty knowledge-base lane must show the explanatory note, not silence'
  );
});

test('renderer never interpolates markup from the view-model — hostile payloads are escaped or dropped', () => {
  const hostile = {
    at_a_glance: ['<script>alert(1)</script> bullet'],
    decisions: [
      { decision: '<img src=x>', choice: 'ok', why: '', sources: ['web'] },
    ],
    findings: {
      web: [
        {
          text: 'finding',
          impact: 'impact',
          anchor: '"><script>alert(4)</script>',
        },
      ],
      kb: [],
      kb_note: '',
    },
    diagram: {
      title: '<script>alert(5)</script>',
      // Legacy raw-SVG field: must be ignored entirely, not sanitized.
      svg: '<svg onload="alert(6)"><script>alert(7)</script></svg>',
      items: [
        {
          type: 'box',
          x: 10,
          y: 10,
          w: 120,
          h: 40,
          label: '</text><script>alert(8)</script>',
        },
        { type: 'arrow', x1: 'javascript:alert(9)', y1: 0, x2: 50, y2: 50 },
        {
          type: 'arrow',
          x1: 10,
          y1: 30,
          x2: 130,
          y2: 30,
          label: 'ok arrow',
        },
      ],
    },
  };
  const { html, fragment } = renderInTemp(hostile, { artifact: true });
  for (const [name, out] of [
    ['page', html],
    ['fragment', fragment],
  ]) {
    assert.ok(
      !out.includes('<script>alert(') && !out.includes('<img'),
      `${name}: view-model text must be escaped before it reaches the HTML — raw tags from any field are an injection`
    );
    assert.ok(
      !out.includes('alert(6)') && !out.includes('alert(7)'),
      `${name}: the legacy raw-svg view-model field must be ignored entirely, never interpolated`
    );
    assert.ok(
      !out.includes('javascript:alert'),
      `${name}: diagram geometry must be numeric-coerced — an item with non-numeric coordinates is dropped`
    );
    assert.ok(
      out.includes('&lt;script&gt;'),
      `${name}: hostile text must appear escaped, proving it was escaped rather than filtered by luck`
    );
  }
  assert.ok(
    html.includes('class="d-box"') && html.includes('viewBox="0 0 860 320"'),
    'the declarative diagram must still render from well-formed items (renderer-drawn SVG, default canvas size)'
  );
  assert.ok(
    html.includes('ok arrow'),
    'well-formed diagram items must survive alongside dropped hostile ones'
  );
});

test('renderer --artifact emits a skeleton-free fragment for hosts that wrap content (e.g. claude.ai artifacts)', () => {
  const { html, fragment } = renderInTemp(SAMPLE_VM, { artifact: true });
  assert.ok(
    !fragment.includes('<!doctype') &&
      !fragment.includes('<html') &&
      !fragment.includes('<body'),
    'the fragment must carry no document skeleton — the publishing host wraps it in its own doctype/head/body'
  );
  assert.ok(
    fragment.includes('<title>') && fragment.includes('<main>'),
    'the fragment must keep the <title> (the host reads it for the page name) and the page content'
  );
  assert.ok(
    fragment.includes('Export failed. Try again.'),
    'the fragment must carry the same verbatim criteria as the standalone page'
  );
  assert.ok(
    html.includes("[data-theme='dark']") &&
      html.includes("[data-theme='light']"),
    'the stylesheet must honor an explicit data-theme stamp (host theme toggles) in both directions, not only prefers-color-scheme'
  );
});

test("renderer matches requirements by exact number — 2.1 must not claim 2.10's card", () => {
  const md = SAMPLE_MD.replace(
    '## 3. Scope and Boundaries',
    `### 2.10. Bulk export of archived reports

- Archived reports can be exported together.
  - **Acceptance Criteria:**
    - [ ] When the user exports an archive, then one file contains every report.

---

## 3. Scope and Boundaries`
  );
  const vm = {
    requirements: [
      {
        match: '2.1',
        one_liner: 'ONE-LINER FOR TWO-POINT-ONE',
        sources: ['interview'],
      },
      {
        match: '2.10',
        one_liner: 'ONE-LINER FOR TWO-POINT-TEN',
        sources: ['kb'],
      },
    ],
  };
  const { html } = renderInTemp(vm, { md });
  const cardTwoTen = html.slice(html.indexOf('id="r2-10"'));
  assert.ok(
    cardTwoTen.includes('ONE-LINER FOR TWO-POINT-TEN') &&
      !cardTwoTen.startsWith('ONE-LINER FOR TWO-POINT-ONE'),
    "requirement 2.10 must get its own one-liner — prefix matching would hand it 2.1's"
  );
  const badgeOfTwoTen = cardTwoTen.slice(0, cardTwoTen.indexOf('</h3>'));
  assert.ok(
    badgeOfTwoTen.includes('>KB<') && !badgeOfTwoTen.includes('>Interview<'),
    'requirement 2.10 must carry its own provenance badge — a mis-attributed badge misleads the reviewer about the evidence behind the requirement'
  );
});

test('renderer survives a malformed-but-valid view-model instead of crashing the page', () => {
  const shapes = [
    { requirements: {} },
    { at_a_glance: 'not an array' },
    { findings: { code: 'oops' } },
    // Entries inside an otherwise well-formed collection, not just the
    // collection itself — these are dereferenced by the renderers.
    { findings: { code: [null] } },
    { findings: { web: ['plain string'], kb: [null, { text: 'ok' }] } },
    { decisions: [null, 'nope'] },
    { requirements: [null] },
    { requirements: [{ match: '2.1', criteria_names: 'not-an-array' }] },
    { requirements: [{ match: '2.1', sources: 'not-an-array' }] },
  ];
  for (const vm of shapes) {
    const { html } = renderInTemp(vm);
    assert.ok(
      html.includes('Export failed. Try again.'),
      `a view-model with a wrong-typed collection (${JSON.stringify(vm).slice(0, 40)}…) must degrade that block, not fail the page — the markdown content must still render`
    );
  }

  // A string criteria_names does not crash — it index-reads as characters — so
  // the loop above would pass with the Array.isArray guard reverted. Pin the
  // guard by its visible effect instead.
  const { html } = renderInTemp({
    requirements: [{ match: '2.1', criteria_names: 'not-an-array' }],
  });
  assert.ok(
    !/<b>[a-z]<\/b>/.test(html),
    'a string criteria_names must be rejected, not indexed character by character into single-letter criterion labels'
  );
});

test('renderer falls back to a default canvas for non-positive diagram dimensions', () => {
  const items = [
    { type: 'box', x: 10, y: 10, w: 100, h: 40, label: 'Only box' },
  ];
  for (const dims of [
    { width: 0, height: -5 },
    { width: -10, height: 0 },
    { width: null, height: 'wide' },
    {},
  ]) {
    const { html } = renderInTemp({ diagram: { ...dims, items } });
    assert.ok(
      html.includes('viewBox="0 0 860 320"'),
      `diagram dimensions ${JSON.stringify(dims)} must fall back to the default canvas — a zero or negative viewBox is invalid SVG and the diagram silently would not draw`
    );
    assert.ok(
      html.includes('Only box'),
      'the diagram items must still render once the canvas falls back'
    );
  }
  const { html } = renderInTemp({
    diagram: { width: 600, height: 200, items },
  });
  assert.ok(
    html.includes('viewBox="0 0 600 200"'),
    'valid positive dimensions must be honored, not overridden by the fallback'
  );
});

test('renderer refuses an --artifact target that would overwrite a canonical file', () => {
  for (const target of ['functional-spec.md', 'functional-spec.html']) {
    const { status, stderr } = renderInTemp(SAMPLE_VM, {
      artifact: true,
      artifactPath: target,
      expectFailure: true,
    });
    assert.notStrictEqual(
      status,
      0,
      `--artifact ${target} must be rejected — writing the fragment there would destroy the canonical spec or its standalone page`
    );
    assert.ok(
      /must not target/.test(stderr),
      `--artifact ${target} must be refused with an explanatory message naming the collision`
    );
  }
});

test('renderer renders markdown tables as tables, not as a wall of pipes', () => {
  const md = SAMPLE_MD.replace(
    '## 3. Scope and Boundaries',
    `## 2b. Supported formats

| Format | Max rows | Notes                |
| ------ | -------: | :------------------: |
| CSV    | 100,000  | Default selection    |
| XLSX   |   50,000 | Preserves formatting |

---

## 3. Scope and Boundaries`
  );
  const { html } = renderInTemp(SAMPLE_VM, { md });
  assert.ok(
    html.includes('<table class="md">'),
    'a markdown table must render as a real table — folded into a paragraph it reads as a wall of pipes and dashes'
  );
  assert.ok(
    html.includes('<th>Format</th>') && html.includes('<td>CSV</td>'),
    'the header row must become <th> cells and body rows <td> cells'
  );
  assert.ok(
    !/<p[^>]*>[^<]*\| -----/.test(html) && !html.includes('| -------- |'),
    'the separator row must be consumed as table structure, never emitted as visible text'
  );
  assert.ok(
    html.includes('style="text-align:right"') &&
      html.includes('style="text-align:center"'),
    'column alignment from the separator row (---: and :---:) must be honored'
  );
  assert.ok(
    html.includes('class="tablewrap"'),
    'a table must sit in an overflow-x wrapper so a wide one scrolls instead of widening the page'
  );
});

test('renderer escapes table cells and leaves non-table pipe lines as prose', () => {
  const md = SAMPLE_MD.replace(
    '## 3. Scope and Boundaries',
    `## 2c. Edges

| Field | Value |
| ----- | ----- |
| <script>alert(1)</script> | **bold** |

A line with | pipes | but no separator row.

## 3. Scope and Boundaries`
  );
  const { html } = renderInTemp(undefined, { md });
  assert.ok(
    !html.includes('<script>alert(1)</script>') &&
      html.includes('&lt;script&gt;'),
    'table cells are markdown content and must be escaped like any other text'
  );
  assert.ok(
    html.includes('<strong>bold</strong>'),
    'inline markdown inside a cell must still render'
  );
  assert.ok(
    html.includes('A line with | pipes | but no separator row.'),
    'pipes without a separator row are not a table — that text must stay prose rather than being eaten'
  );
});

test('renderer degrades to a generic render when no view-model is given — it never fails the page', () => {
  const { html } = renderInTemp(undefined);
  assert.ok(
    html.includes('Export failed. Try again.'),
    'without a view-model, criteria must still render from the markdown alone'
  );
  assert.ok(
    html.includes('Overview and Rationale'),
    'without an at-a-glance block, the overview section must render generically instead of being dropped'
  );
  assert.ok(
    !html.includes('Decisions to approve'),
    'view-model-only sections must be omitted, not rendered empty, when no view-model is given'
  );
});

// Content the renderer used to drop or mis-anchor. Both requirement shapes are
// covered: the template's flat bullets and numbered "### N.M" subsections.
const FLAT_LOSSLESS_MD = `# Functional Specification: Fixture

- **Status:** Draft

## 1. Overview

Some overview.

## 2. Functional Requirements

LEADIN-FLAT intro paragraph.

- **Rule one:** first requirement.
  - NESTED-DETAIL plain sub bullet.
  - **Acceptance Criteria:**
    - [ ] Criterion A
- BARE-REQUIREMENT with no criteria.
- **Rule three:** third.
  - **Acceptance Criteria:**
    - [x] Criterion C

## 3. Scope and Boundaries

SCOPE-LEADIN text before subsections.

### In-Scope

- thing in

### Out-of-Scope

- thing out
`;

const SUBSECTIONS_LOSSLESS_MD = `# Functional Specification: Subs

- **Status:** Draft

## 1. Functional Requirements

LEADIN-SUBS intro.

### 1.1 Req

- [ ] c1

### 1.2 Req

- [ ] c2

### 1.12 Req

- [ ] c12

## 11. More Requirements

### 11.2 Other

- [ ] cx
`;

function cardIds(html) {
  return [...html.matchAll(/<section class="req" id="([^"]*)"/g)].map(
    (m) => m[1]
  );
}

test('renderer keeps an indented plain bullet under a requirement and still hides the Acceptance Criteria label', () => {
  const { html } = renderInTemp(undefined, { md: FLAT_LOSSLESS_MD });
  assert.ok(
    html.includes('<p class="prose">NESTED-DETAIL plain sub bullet.</p>'),
    'an indented non-checkbox bullet is requirement prose and must reach the page — dropping it loses contract text the header promises to extract verbatim'
  );
  assert.ok(
    !/Acceptance Criteria:/.test(html),
    'the nested **Acceptance Criteria:** label must not render as prose — the criteria block already carries its own heading'
  );
  assert.ok(
    html.includes('Criterion A') && html.includes('Criterion C'),
    'criteria nested under the label must still be extracted'
  );
});

test('renderer keeps a flat requirement that has no acceptance criteria, without renumbering its neighbours', () => {
  const { html } = renderInTemp(undefined, { md: FLAT_LOSSLESS_MD });
  assert.ok(
    html.includes('BARE-REQUIREMENT with no criteria.'),
    'a flat requirement bullet without criteria must still render, as a criteria-less ### subsection does'
  );
  assert.deepStrictEqual(
    cardIds(html),
    ['r21', 'r22', 'r23'],
    'flat requirements are numbered by position, so the criteria-less one is card r22 and the third stays r23'
  );
});

test('renderer keeps text written before the first requirement, in the flat shape and in the ### N.M shape', () => {
  const flat = renderInTemp(undefined, { md: FLAT_LOSSLESS_MD }).html;
  assert.ok(
    flat.includes('<p class="prose">LEADIN-FLAT intro paragraph.</p>'),
    'flat shape: a paragraph between the section heading and the first requirement bullet must reach the page'
  );
  assert.ok(
    flat.indexOf('LEADIN-FLAT') < flat.indexOf('id="r21"'),
    'flat shape: the lead-in text must render above the first requirement card'
  );
  const subs = renderInTemp(undefined, { md: SUBSECTIONS_LOSSLESS_MD }).html;
  assert.ok(
    subs.includes('<p class="prose">LEADIN-SUBS intro.</p>'),
    '### N.M shape: text between the section heading and the first subsection must reach the page'
  );
  assert.ok(
    subs.indexOf('LEADIN-SUBS') < subs.indexOf('id="r11"'),
    '### N.M shape: the lead-in text must render above the first requirement card'
  );
  assert.strictEqual(
    subs.split('LEADIN-SUBS').length - 1,
    1,
    'the lead-in text must render once, not once per requirement card'
  );
});

test('renderer shows a checkbox written before the first requirement — the status bar counts it', () => {
  const md = SUBSECTIONS_LOSSLESS_MD.replace(
    'LEADIN-SUBS intro.',
    'LEADIN-SUBS intro.\n\n- [x] LEAD-CRITERION holds for every requirement'
  );
  const { html } = renderInTemp(undefined, { md });
  assert.ok(
    html.includes('1 of 5 criteria verified'),
    'the status bar counts the section-level checkbox together with the four requirement criteria'
  );
  assert.ok(
    html.includes('LEAD-CRITERION holds for every requirement'),
    'a counted criterion must also be shown — the page must never count criteria it does not show'
  );
});

test('renderer keeps text written under the Scope heading before its subsections', () => {
  const { html } = renderInTemp(undefined, { md: FLAT_LOSSLESS_MD });
  assert.ok(
    html.includes('<p>SCOPE-LEADIN text before subsections.</p>'),
    'text directly under the Scope heading must reach the page'
  );
  assert.ok(
    html.indexOf('id="scope"') < html.indexOf('SCOPE-LEADIN') &&
      html.indexOf('SCOPE-LEADIN') < html.indexOf('<div class="cols">'),
    'the Scope lead-in must sit between the Scope heading and the in/out columns'
  );
  assert.ok(
    html.includes('<li>thing in</li>') && html.includes('<li>thing out</li>'),
    'the in-scope and out-of-scope columns must still render'
  );
});

test('renderer gives every requirement card a unique id — 1.12 and 11.2 must not share one, and one-digit items keep the rNM form', () => {
  const vm = {
    findings: {
      code: [
        { text: 'FINDING-FOR-1-12', impact: 'x', anchor: '#r1-12' },
        { text: 'FINDING-FOR-11-2', impact: 'x', anchor: '#r112' },
      ],
    },
  };
  const { html } = renderInTemp(vm, { md: SUBSECTIONS_LOSSLESS_MD });
  const ids = cardIds(html);
  assert.deepStrictEqual(
    ids,
    ['r11', 'r12', 'r1-12', 'r112'],
    'a two-digit item keeps a dash (1.12 -> r1-12) so it cannot collide with 11.2 (r112); one-digit items stay rNM'
  );
  assert.strictEqual(
    new Set(ids).size,
    ids.length,
    'two cards sharing an HTML id makes a finding link land on the wrong requirement'
  );
  assert.ok(
    html.includes('href="#r1-12"') && html.includes('href="#r112"'),
    'findings anchored to #r1-12 and #r112 must both link, each to its own card'
  );
  const sample = renderInTemp(SAMPLE_VM).html;
  assert.deepStrictEqual(
    cardIds(sample),
    ['r21'],
    'the documented #r21 anchor for requirement 2.1 must stay unchanged'
  );
});

test('renderer styles the findings tab buttons with a valid font declaration', () => {
  const { html } = renderInTemp(SAMPLE_VM);
  const rule = (html.match(/\.tabbar button \{[^}]*\}/) || [''])[0];
  assert.ok(rule, 'the page stylesheet must carry a .tabbar button rule');
  assert.ok(
    !/font:\s*[^;]*\S\s+inherit\s*;/.test(rule),
    'the font shorthand must not mix inherit with other values — browsers discard the whole declaration'
  );
  assert.ok(
    /font:\s*inherit;/.test(rule) &&
      /font-weight:\s*600;/.test(rule) &&
      /font-size:\s*14px;/.test(rule) &&
      /line-height:\s*1\.4;/.test(rule),
    'the tab buttons must inherit the page font and set weight 600, size 14px and line-height 1.4 as separate valid declarations'
  );
});

test('renderer shows a checkbox written under the Scope heading — the status bar counts it', () => {
  const md = FLAT_LOSSLESS_MD.replace(
    'SCOPE-LEADIN text before subsections.',
    'SCOPE-LEADIN text before subsections.\n\n- [x] SCOPE-CRITERION agreed with the owner'
  );
  const { html } = renderInTemp(undefined, { md });
  assert.ok(
    html.includes('2 of 3 criteria verified'),
    'the status bar counts the Scope-level checkbox together with the two requirement criteria'
  );
  assert.ok(
    html.includes('SCOPE-CRITERION agreed with the owner'),
    'a counted criterion must also be shown — the page must never count criteria it does not show'
  );
  assert.ok(
    html.indexOf('id="scope"') < html.indexOf('SCOPE-CRITERION') &&
      html.indexOf('SCOPE-CRITERION') < html.indexOf('<div class="cols">'),
    'the Scope-level checkbox must sit between the Scope heading and the in/out columns'
  );
});

test('renderer labels a source badge from its own table only — an inherited property name is not a known source', () => {
  const vm = {
    decisions: [
      {
        decision: 'D',
        choice: 'C',
        sources: ['constructor', '__proto__', 'web'],
      },
    ],
  };
  const { html } = renderInTemp(vm);
  assert.ok(
    !html.includes('[native code]') && !html.includes('[object Object]'),
    'a source named constructor or __proto__ must not print an inherited Object property as its label'
  );
  assert.ok(
    html.includes('<span class="src kb">constructor</span>') &&
      html.includes('<span class="src kb">__proto__</span>'),
    'an unknown source name renders as its own escaped text with the fallback badge class'
  );
  assert.ok(
    html.includes('<span class="src web">Web</span>'),
    'a known source keeps its label and class'
  );
});
