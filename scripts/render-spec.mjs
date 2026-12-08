#!/usr/bin/env node
/**
 * render-spec.mjs — deterministic review-page renderer for /awos:spec.
 *
 * Usage:
 *   node render-spec.mjs <spec-dir> [view-model.json] [--artifact <fragment-out>]
 *
 * The view-model is optional (a missing one renders generically). With
 * --artifact the same page is also written to <fragment-out> without its
 * document skeleton, for hosts that supply their own (claude.ai artifacts).
 *
 * Reads <spec-dir>/functional-spec.md (the canonical, model-facing contract)
 * plus an LLM-authored view-model JSON (an ephemeral file — authored in-session,
 * never stored in the project), and writes <spec-dir>/functional-spec.html,
 * the human-facing review lens. All requirement prose and acceptance criteria
 * are extracted verbatim from the markdown — this script composes and styles,
 * it never rewrites contract text.
 *
 * Parsing is syntax-driven, not template-driven: headings become sections,
 * checkbox lists become criteria, and anything unrecognized renders as a plain
 * section. A missing or empty view-model degrades to a generic render; it
 * never fails the page.
 *
 * The diagram is declarative: the renderer draws the SVG itself from
 * box/arrow/text items — geometry is numeric-coerced and every label is
 * escaped. Raw SVG/HTML from the view-model is never interpolated (the
 * view-model is authored after web research and is untrusted as markup);
 * a raw "svg" field is ignored.
 *
 * View-model schema (all fields optional):
 * {
 *   "at_a_glance": ["plain-language bullet", ...],
 *   "decisions": [{ "decision", "choice", "why", "sources": ["interview"|"code"|"web"|"kb"] }],
 *   "diagram": {
 *     "title": "Session lifecycle", "note": "caption",
 *     "width": 880, "height": 320,
 *     "items": [
 *       { "type": "box", "x", "y", "w", "h", "label", "sublabel" },
 *       { "type": "arrow", "x1", "y1", "x2", "y2", "label", "dashed": true, "bend": 40 },
 *       { "type": "text", "x", "y", "text" }
 *     ]
 *   },
 *   "findings": {
 *     "code": [{ "text", "impact", "anchor": "#r21" }], "web": [...], "kb": [...],
 *     "kb_note": "shown when the kb list is empty"
 *   },
 *   "requirements": [{ "match": "2.1", "one_liner", "sources": [...], "criteria_names": ["...", ...] }]
 * }
 *
 * A finding's anchor is the requirement card id: "r" + section + item for a
 * one-digit item ("2.1" -> "#r21"), with a dash before a two-digit item
 * ("1.12" -> "#r1-12") so that 1.12 and 11.2 never share an id.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SOURCE_LABELS = {
  interview: 'Interview',
  code: 'Codebase',
  web: 'Web',
  kb: 'KB',
};

function esc(s) {
  return String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

// Minimal inline markdown: bold, code, emphasis. Applied after escaping.
function inline(s) {
  return esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>')
    .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');
}

function badge(src) {
  const key = String(src).toLowerCase();
  // Own keys only: "constructor" or "__proto__" as a source name would
  // otherwise find an inherited property and print it as the label.
  const known = Object.hasOwn(SOURCE_LABELS, key);
  const label = known ? SOURCE_LABELS[key] : esc(src);
  const cls = known ? key : 'kb';
  return `<span class="src ${cls}">${label}</span>`;
}

function anchorFor(heading) {
  const num = heading.match(/^(\d+)\.(\d+)/);
  // "2.1" -> "r21". A two-digit item keeps a separator ("1.12" -> "r1-12"):
  // plain concatenation would give 1.12 and 11.2 the same id.
  if (num)
    return num[2].length > 1 ? `r${num[1]}-${num[2]}` : `r${num[1]}${num[2]}`;
  return (
    'r-' +
    heading
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40)
  );
}

// ---------------------------------------------------------------------------
// Markdown parsing (line-based, syntax-driven)
// ---------------------------------------------------------------------------

function parseSpec(md) {
  const lines = md.split('\n');
  const spec = { title: '', meta: {}, sections: [] };
  let current = null; // current level-2 section
  let sub = null; // current level-3 subsection

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const h1 = line.match(/^# (.+)$/);
    if (h1 && !spec.title) {
      spec.title = h1[1].replace(/^Functional Specification:\s*/i, '').trim();
      continue;
    }

    const h2 = line.match(/^## (.+)$/);
    if (h2) {
      current = { title: h2[1].trim(), subs: [], body: [] };
      sub = null;
      spec.sections.push(current);
      continue;
    }

    const h3 = line.match(/^### (.+)$/);
    if (h3 && current) {
      sub = { title: h3[1].trim(), body: [] };
      current.subs.push(sub);
      continue;
    }

    // Metadata bullets before the first section: - **Key:** value
    if (!current) {
      const meta = line.match(/^- \*\*(.+?):\*\*\s*(.+)$/);
      if (meta) spec.meta[meta[1].trim()] = meta[2].trim();
      continue;
    }

    (sub ? sub.body : current.body).push(line);
  }
  return spec;
}

// A GitHub-flavored table separator: only pipes, dashes, colons and space,
// carrying at least one of each of the first two (e.g. "| --- | :--: |").
function isTableSeparator(line) {
  return /^[\s|:-]+$/.test(line) && line.includes('-') && line.includes('|');
}

function splitRow(line) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

function alignmentsFrom(separator) {
  return splitRow(separator).map((spec) => {
    const left = spec.startsWith(':');
    const right = spec.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

// A table is a header row followed by a separator row. Returns the parsed
// table and the index just past it, or null when the lines are not one.
function parseTableAt(body, start) {
  const header = body[start];
  const separator = body[start + 1];
  if (!header || !header.includes('|')) return null;
  if (!separator || !isTableSeparator(separator)) return null;

  const head = splitRow(header);
  const align = alignmentsFrom(separator);
  const rows = [];
  let i = start + 2;
  while (i < body.length && body[i].trim() && body[i].includes('|')) {
    rows.push(splitRow(body[i]));
    i++;
  }
  return { table: { type: 'table', head, align, rows }, next: i };
}

// From a body (array of lines), extract checkbox criteria (joining wrapped
// continuation lines) and the ordered content blocks — paragraphs, top-level
// bullets, and tables. `prose` keeps the text-only view every existing caller
// expects; `blocks` preserves order and type so tables can render as tables.
function parseBody(body) {
  const criteria = [];
  const blocks = [];
  const pushText = (text) => blocks.push({ type: 'text', text });
  let i = 0;
  while (i < body.length) {
    const line = body[i];
    const check = line.match(/^(\s*)- \[( |x|X)\]\s*(.*)$/);
    if (check) {
      const indent = check[1].length;
      let text = check[3];
      i++;
      while (i < body.length) {
        const next = body[i];
        if (!next.trim()) break;
        if (/^#{1,6} /.test(next)) break;
        const bullet = next.match(/^(\s*)- /);
        if (bullet && bullet[1].length <= indent) break;
        if (bullet && next.match(/^\s*- \[( |x|X)\]/)) break;
        text += ' ' + next.trim();
        i++;
      }
      criteria.push({ text, checked: check[2].toLowerCase() === 'x' });
      continue;
    }

    const bullet = line.match(/^- (.+)$/);
    if (bullet) {
      let text = bullet[1];
      i++;
      while (i < body.length) {
        const next = body[i];
        if (!next.trim()) break;
        if (/^\s*- /.test(next) || /^#{1,6} /.test(next)) break;
        text += ' ' + next.trim();
        i++;
      }
      if (!/^\*\*Acceptance Criteria:?\*\*/i.test(text.trim())) {
        pushText(text);
      }
      continue;
    }

    // An indented bullet that is not a checkbox is requirement prose too
    // (a detail under a top-level bullet); only the acceptance label is not.
    const nested = line.match(/^\s+- (.+)$/);
    if (nested) {
      let text = nested[1];
      i++;
      while (i < body.length) {
        const next = body[i];
        if (!next.trim()) break;
        if (/^\s*- /.test(next) || /^#{1,6} /.test(next)) break;
        text += ' ' + next.trim();
        i++;
      }
      if (!/^\*\*Acceptance Criteria:?\*\*/i.test(text.trim())) {
        pushText(text);
      }
      continue;
    }

    // Tables are checked before the paragraph branch below: their rows are
    // neither bullets nor a bare rule, so that branch would otherwise fold the
    // whole table — pipes, dashes and all — into one run-on paragraph.
    const parsedTable = parseTableAt(body, i);
    if (parsedTable) {
      blocks.push(parsedTable.table);
      i = parsedTable.next;
      continue;
    }

    if (line.trim() && !/^---\s*$/.test(line) && !/^\s*- /.test(line)) {
      let text = line.trim();
      i++;
      while (i < body.length) {
        const next = body[i];
        if (!next.trim() || /^\s*- /.test(next) || /^#{1,6} /.test(next)) break;
        text += ' ' + next.trim();
        i++;
      }
      pushText(text);
      continue;
    }
    i++;
  }
  const prose = blocks.filter((b) => b.type === 'text').map((b) => b.text);
  return { criteria, prose, blocks };
}

// The template writes requirements as flat bullets with a nested acceptance
// checklist, while models often emit numbered "### N.M" subsections instead.
// Both are real. Split the flat shape into the same per-requirement units the
// subsection shape yields, numbered positionally from the section heading
// (section "2. Functional Requirements" -> 2.1, 2.2, …) so a view-model entry
// matching "2.1" and a finding anchored to "#r21" resolve identically in both.
function splitFlatRequirements(section) {
  const sectionNumber = (section.title.match(/^(\d+)/) || [])[1];
  if (!sectionNumber) return [];
  // Only a section that actually carries criteria — otherwise an ordinary
  // bulleted prose section would render as a wall of empty requirement cards.
  if (!parseBody(section.body).criteria.length) return [];

  const groups = [];
  const lead = [];
  for (const line of section.body) {
    const top = line.match(/^- (.+)$/);
    const isCheckbox = /^- \[( |x|X)\]/.test(line);
    const isLabel =
      top && /^\*\*Acceptance Criteria:?\*\*/i.test(top[1].trim());
    if (top && !isCheckbox && !isLabel) {
      groups.push([line]);
    } else if (groups.length) {
      groups[groups.length - 1].push(line);
    } else {
      lead.push(line);
    }
  }

  // A requirement without criteria still renders, as it does in the
  // subsection shape. Text before the first requirement rides on the first
  // unit as `lead` and renders above its card.
  return groups.map((body, idx) => ({
    title: `${sectionNumber}.${idx + 1}`,
    body,
    ...(idx === 0 ? { lead } : {}),
  }));
}

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

function findVmRequirement(vm, heading) {
  // Exact leading-number match: a substring test would attach 2.1's one-liner
  // and provenance badges to a 2.10 heading.
  const numbered = heading.match(/^(\d+(?:\.\d+)*)/);
  const number = numbered ? numbered[1] : null;
  const reqs = Array.isArray(vm && vm.requirements) ? vm.requirements : [];
  return (
    reqs.find(
      (r) => r && r.match && String(r.match).replace(/\.$/, '') === number
    ) || null
  );
}

function renderCriteria(parsed, vmReq) {
  const names = Array.isArray(vmReq && vmReq.criteria_names)
    ? vmReq.criteria_names
    : [];
  const done = parsed.criteria.filter((c) => c.checked).length;
  const items = parsed.criteria
    .map((c, idx) => {
      const name = names[idx] ? `<b>${inline(names[idx])}</b>` : '';
      return `<li class="${c.checked ? 'done' : ''}">${name}${inline(c.text)}</li>`;
    })
    .join('\n');
  return `<details class="ac"><summary>Acceptance criteria — ${parsed.criteria.length} (${done} verified)</summary><ul>
${items}
</ul></details>`;
}

function renderTable(t) {
  const cell = (text, tag, align) =>
    `<${tag}${align && align !== 'left' ? ` style="text-align:${align}"` : ''}>${inline(text)}</${tag}>`;
  const head = t.head.length
    ? `<thead><tr>${t.head.map((c, i) => cell(c, 'th', t.align[i])).join('')}</tr></thead>`
    : '';
  const rows = t.rows
    .map(
      (row) =>
        `<tr>${row.map((c, i) => cell(c, 'td', t.align[i])).join('')}</tr>`
    )
    .join('\n');
  // The wrapper scrolls a wide table instead of letting it widen the page.
  return `<div class="tablewrap"><table class="md">${head}<tbody>
${rows}
</tbody></table></div>`;
}

// Render the ordered blocks of a body, with text laid out by the caller's
// element (a paragraph in a card, a list item in a generic section) and tables
// always rendered as tables.
function renderBlocks(blocks, textTag, textClass) {
  return blocks
    .map((b) => {
      if (b.type === 'table') return renderTable(b);
      const cls = textClass ? ` class="${textClass}"` : '';
      return `<${textTag}${cls}>${inline(b.text)}</${textTag}>`;
    })
    .join('\n');
}

// Text a section carries before its first requirement or subsection: above
// the first requirement card, or between the Scope heading and its columns. A
// checkbox written there is shown too, because the status bar counts it.
function renderLead(lines, textClass = 'prose') {
  const parsed = parseBody(lines || []);
  const parts = [renderBlocks(parsed.blocks, 'p', textClass)];
  if (parsed.criteria.length) parts.push(renderCriteria(parsed, null));
  const html = parts.filter(Boolean).join('\n');
  return html ? `${html}\n` : '';
}

function renderRequirement(sub, vm) {
  const parsed = parseBody(sub.body);
  const vmReq = findVmRequirement(vm, sub.title);
  const id = anchorFor(sub.title);
  const badges = (Array.isArray(vmReq && vmReq.sources) ? vmReq.sources : [])
    .map(badge)
    .join(' ');
  const oneLiner =
    vmReq && vmReq.one_liner
      ? `<p class="oneliner">${inline(vmReq.one_liner)}</p>`
      : '';
  const prose = renderBlocks(parsed.blocks, 'p', 'prose');
  return `${renderLead(sub.lead)}<section class="req" id="${id}">
  <h3><span>${inline(sub.title)}</span><span class="provrow">${badges}</span></h3>
  ${oneLiner}
  ${prose}
  ${parsed.criteria.length ? renderCriteria(parsed, vmReq) : ''}
</section>`;
}

function renderGenericSection(section) {
  const own = parseBody(section.body);
  const parts = [`<h2>${inline(section.title)}</h2>`];
  if (own.blocks.length || own.criteria.length) {
    parts.push(renderBlocks(own.blocks, 'p', ''));
    if (own.criteria.length) parts.push(renderCriteria(own, null));
  }
  for (const sub of section.subs) {
    parts.push(`<h4>${inline(sub.title)}</h4>`);
    const parsed = parseBody(sub.body);
    if (parsed.prose.length) {
      parts.push(
        `<ul>${parsed.prose.map((p) => `<li>${inline(p)}</li>`).join('\n')}</ul>`
      );
    }
    for (const block of parsed.blocks) {
      if (block.type === 'table') parts.push(renderTable(block));
    }
    if (parsed.criteria.length) parts.push(renderCriteria(parsed, null));
  }
  return parts.filter(Boolean).join('\n');
}

function renderScope(section) {
  const cols = section.subs
    .map((sub) => {
      const parsed = parseBody(sub.body);
      const items = parsed.prose.map((p) => `<li>${inline(p)}</li>`).join('\n');
      const tables = parsed.blocks
        .filter((b) => b.type === 'table')
        .map(renderTable)
        .join('\n');
      return `<div><h4>${inline(sub.title)}</h4><ul>${items}</ul>${tables}</div>`;
    })
    .join('\n');
  if (!cols) return renderGenericSection(section);
  return `<h2 id="scope">${inline(section.title)}</h2>\n${renderLead(section.body, '')}<div class="cols">${cols}</div>`;
}

function renderDecisions(vm) {
  const decisions = (vm && vm.decisions) || [];
  if (!decisions.length) return '';
  const rows = decisions
    .map(
      (d) => `<tr>
    <td>${inline(d.decision || '')}</td>
    <td>${inline(d.choice || '')}${d.why ? `<span class="why">${inline(d.why)}</span>` : ''}</td>
    <td>${(Array.isArray(d.sources) ? d.sources : []).map(badge).join(' ')}</td>
  </tr>`
    )
    .join('\n');
  return `<h2 id="decisions">Decisions to approve</h2>
<p class="meta">These are the judgment calls in this spec — the things a reviewer might want to challenge. Everything else follows from them.</p>
<table class="decisions">
  <tr><th>Decision</th><th>Choice</th><th>Source</th></tr>
${rows}
</table>`;
}

function renderFindings(vm, knownAnchors) {
  const groups = [
    ['code', 'Codebase exploration'],
    ['web', 'Web research'],
    ['kb', 'Knowledge base'],
  ];
  const findings = (vm && vm.findings) || {};
  const hasAny = groups.some((g) => (findings[g[0]] || []).length);
  if (!hasAny && !findings.kb_note) return '';

  const tabs = groups
    .map(([key, label], idx) => {
      const n = (findings[key] || []).length;
      return `<button class="${idx === 0 ? 'active' : ''}" role="tab" onclick="tab(${idx}, this)">${label} <span class="count">· ${n}</span></button>`;
    })
    .join('\n');

  const panels = groups
    .map(([key], idx) => {
      const items = findings[key] || [];
      let inner;
      if (!items.length) {
        const note =
          key === 'kb' && findings.kb_note
            ? findings.kb_note
            : 'This lane produced no findings for this spec.';
        inner = `<div class="empty">${inline(note)}</div>`;
      } else {
        inner = `<ul class="findings">${items
          .map((f) => {
            const anchor =
              f.anchor && knownAnchors.has(String(f.anchor).replace('#', ''))
                ? `<a href="${esc(f.anchor)}">`
                : null;
            const impact = f.impact
              ? `<span class="impact">→ ${anchor ? anchor + inline(f.impact) + '</a>' : inline(f.impact)}</span>`
              : '';
            return `<li>${inline(f.text || '')}${impact}</li>`;
          })
          .join('\n')}</ul>`;
      }
      return `<div class="tabpanel ${idx === 0 ? 'active' : ''}">${inner}</div>`;
    })
    .join('\n');

  return `<h2 id="findings">Findings that shaped this spec</h2>
<p class="meta">What the research phase discovered and where it landed. The technical detail behind each finding lives in <code>research-notes.md</code>.</p>
<div class="tabs">
  <div class="tabbar" role="tablist">
${tabs}
  </div>
${panels}
</div>`;
}

function num(v, fallback = null) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function renderDiagramItem(item) {
  if (!item || typeof item !== 'object') return '';
  if (item.type === 'box') {
    const x = num(item.x);
    const y = num(item.y);
    const w = num(item.w);
    const h = num(item.h);
    if (
      x === null ||
      y === null ||
      w === null ||
      h === null ||
      w <= 0 ||
      h <= 0
    )
      return '';
    const cx = x + w / 2;
    const label = item.label
      ? `<text class="d-label" x="${cx}" y="${y + h / 2 + (item.sublabel ? -3 : 5)}" text-anchor="middle">${esc(item.label)}</text>`
      : '';
    const sublabel = item.sublabel
      ? `<text class="d-sublabel" x="${cx}" y="${y + h / 2 + 14}" text-anchor="middle">${esc(item.sublabel)}</text>`
      : '';
    return `<rect class="d-box" x="${x}" y="${y}" width="${w}" height="${h}" rx="8"/>${label}${sublabel}`;
  }
  if (item.type === 'arrow') {
    const x1 = num(item.x1);
    const y1 = num(item.y1);
    const x2 = num(item.x2);
    const y2 = num(item.y2);
    if (x1 === null || y1 === null || x2 === null || y2 === null) return '';
    const bend = num(item.bend, 0);
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    // Control point offset perpendicular to the line (curved arrows, loops).
    const len = Math.hypot(x2 - x1, y2 - y1) || 1;
    const cx = mx + (bend * (y2 - y1)) / len;
    const cy = my - (bend * (x2 - x1)) / len;
    const d = bend
      ? `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`
      : `M ${x1} ${y1} L ${x2} ${y2}`;
    const path = `<path class="d-arrow${item.dashed ? ' dashed' : ''}" d="${d}" marker-end="url(#d-head)"/>`;
    // Label at the curve midpoint, nudged off the line.
    const lx = bend ? mx / 2 + cx / 2 : mx;
    const ly = (bend ? my / 2 + cy / 2 : my) - 6;
    const label = item.label
      ? `<text class="d-sublabel" x="${lx}" y="${ly}" text-anchor="middle">${esc(item.label)}</text>`
      : '';
    return path + label;
  }
  if (item.type === 'text') {
    const x = num(item.x);
    const y = num(item.y);
    if (x === null || y === null || !item.text) return '';
    return `<text class="d-label" x="${x}" y="${y}">${esc(item.text)}</text>`;
  }
  return '';
}

function renderDiagram(vm) {
  // Declarative items only — the view-model never supplies markup (see the
  // header note); anything but well-formed box/arrow/text items is skipped.
  const d = vm && vm.diagram;
  if (!d || !Array.isArray(d.items)) return '';
  const body = d.items.map(renderDiagramItem).filter(Boolean).join('\n');
  if (!body) return '';
  // A zero or negative dimension yields an invalid viewBox and the diagram
  // silently does not draw — fall back to the default canvas instead.
  const positive = (v, fallback) => {
    const n = num(v, null);
    return n !== null && n > 0 ? n : fallback;
  };
  const w = positive(d.width, 860);
  const h = positive(d.height, 320);
  return `<h2 id="lifecycle">${inline(d.title || 'Overview diagram')}</h2>
<div class="diagram-wrap"><svg viewBox="0 0 ${w} ${h}" role="img" xmlns="http://www.w3.org/2000/svg">
<defs><marker id="d-head" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M 0 0 L 8 4 L 0 8 z" class="d-head"/></marker></defs>
${body}
</svg></div>
${d.note ? `<div class="diagram-note">${inline(d.note)}</div>` : ''}`;
}

const LIGHT_VARS = `
    --bg: #ffffff; --panel: #f6f7f9; --ink: #1c2430; --muted: #5b6572;
    --line: #e3e7ec; --accent: #2563eb;
    --src-interview: #2563eb; --src-code: #7c3aed; --src-web: #0f766e; --src-kb: #b45309;
    --ok: #15803d; --pending: #9aa3ad; --warn: #b45309; --chip-ink: #ffffff;
`;

const DARK_VARS = `
    --bg: #10151c; --panel: #171e27; --ink: #e8edf3; --muted: #9aa7b5;
    --line: #26303c; --accent: #60a5fa;
    --src-interview: #60a5fa; --src-code: #bda6f5; --src-web: #4fd1c0; --src-kb: #f0b26b;
    --ok: #4ade80; --pending: #64748b; --warn: #f0b26b; --chip-ink: #10151c;
`;

// The data-theme overrides let a hosting page's explicit theme toggle (e.g.
// the claude.ai artifact viewer stamping data-theme on the root element) win
// over the OS preference; standalone file:// viewing falls back to the media
// query alone.
const CSS = `
  :root {${LIGHT_VARS}}
  @media (prefers-color-scheme: dark) {
    :root {${DARK_VARS}}
  }
  :root[data-theme='dark'] {${DARK_VARS}}
  :root[data-theme='light'] {${LIGHT_VARS}}
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--ink); font: 16px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 860px; margin: 0 auto; padding: 36px 28px 80px; }
  @media (max-width: 700px) { main { padding: 20px 16px 60px; } }
  h1 { font-size: 26px; line-height: 1.25; margin: 0 0 6px; }
  h2 { font-size: 20px; margin: 42px 0 12px; }
  h4 { margin: 14px 0 6px; font-size: 14px; }
  .meta { color: var(--muted); font-size: 14px; margin-bottom: 4px; }
  .statusbar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin: 14px 0 6px; }
  .status-chip { font-size: 12.5px; font-weight: 600; padding: 3px 10px; border-radius: 999px; background: var(--warn); color: var(--chip-ink); }
  .progress { font-size: 13px; color: var(--muted); }
  .bar { display: inline-block; width: 140px; height: 7px; border-radius: 4px; background: var(--line); vertical-align: middle; margin: 0 6px; overflow: hidden; }
  .bar > i { display: block; height: 100%; background: var(--ok); }
  .src { display: inline-block; font-size: 11px; font-weight: 600; padding: 1px 8px; border-radius: 999px; color: var(--chip-ink); white-space: nowrap; }
  .src.interview { background: var(--src-interview); }
  .src.code { background: var(--src-code); }
  .src.web { background: var(--src-web); }
  .src.kb { background: var(--src-kb); }
  .glance { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 18px 22px; margin-top: 14px; }
  .glance ul { margin: 8px 0 0; padding-left: 20px; }
  .glance li { margin: 6px 0; }
  table.decisions { width: 100%; border-collapse: collapse; font-size: 14px; margin-top: 10px; }
  table.decisions th { text-align: left; font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); padding: 8px 10px; border-bottom: 2px solid var(--line); }
  table.decisions td { padding: 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
  table.decisions td:first-child { font-weight: 600; width: 26%; }
  .why { color: var(--muted); font-size: 13px; display: block; margin-top: 2px; }
  .diagram-wrap { overflow-x: auto; margin-top: 12px; }
  .diagram-note { font-size: 12.5px; color: var(--muted); margin-top: 4px; }
  .diagram-wrap svg { max-width: 100%; height: auto; display: block; }
  .d-box { fill: var(--panel); stroke: var(--line); stroke-width: 1.5; }
  .d-label { fill: var(--ink); font-size: 13px; font-weight: 600; }
  .d-sublabel { fill: var(--muted); font-size: 11.5px; }
  .d-arrow { stroke: var(--muted); stroke-width: 1.5; fill: none; }
  .d-arrow.dashed { stroke-dasharray: 5 4; }
  .d-head { fill: var(--muted); }
  .tabs { margin-top: 12px; }
  .tabbar { display: flex; gap: 4px; border-bottom: 2px solid var(--line); }
  .tabbar button { appearance: none; border: none; background: none; color: var(--muted); font: inherit; font-weight: 600; font-size: 14px; line-height: 1.4; padding: 8px 14px; cursor: pointer; border-bottom: 2px solid transparent; margin-bottom: -2px; }
  .tabbar button.active { color: var(--ink); border-bottom-color: var(--accent); }
  .tabbar button .count { font-weight: 400; color: var(--muted); font-size: 12.5px; }
  .tabpanel { display: none; padding: 6px 2px 0; }
  .tabpanel.active { display: block; }
  ul.findings { list-style: none; margin: 10px 0 0; padding: 0; }
  ul.findings li { margin: 0; padding: 12px 4px; border-bottom: 1px solid var(--line); font-size: 14.5px; }
  ul.findings li:last-child { border-bottom: none; }
  .impact { display: block; font-size: 13px; color: var(--muted); margin-top: 3px; }
  .impact a { color: var(--accent); text-decoration: none; }
  .impact a:hover { text-decoration: underline; }
  .empty { color: var(--muted); font-size: 14px; padding: 16px 4px; }
  .req { border: 1px solid var(--line); border-radius: 10px; padding: 18px 22px; margin: 16px 0; }
  .req h3 { margin: 0 0 4px; font-size: 16.5px; display: flex; flex-wrap: wrap; gap: 8px; align-items: baseline; justify-content: space-between; }
  .req h3 .provrow { display: flex; gap: 5px; }
  .req .oneliner { margin: 2px 0 6px; }
  .req .prose { color: var(--muted); font-size: 14px; margin: 0 0 4px; }
  details.ac { margin-top: 10px; border-top: 1px dashed var(--line); padding-top: 8px; }
  details.ac summary { cursor: pointer; font-size: 13.5px; color: var(--accent); font-weight: 600; }
  details.ac ul { list-style: none; padding-left: 4px; margin: 10px 0 2px; }
  details.ac li { margin: 10px 0; padding-left: 26px; position: relative; font-size: 14.5px; }
  details.ac li::before { content: "☐"; position: absolute; left: 2px; top: 0; color: var(--pending); font-size: 15px; }
  details.ac li.done::before { content: "☑"; color: var(--ok); }
  details.ac li b { display: block; font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); }
  .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; margin-top: 10px; }
  @media (max-width: 700px) { .cols { grid-template-columns: 1fr; } }
  .cols h4 { margin: 0 0 6px; }
  .cols ul { margin: 0; padding-left: 20px; font-size: 14px; }
  .cols li { margin: 5px 0; }
  footer { margin-top: 56px; padding-top: 16px; border-top: 1px solid var(--line); font-size: 12.5px; color: var(--muted); }
  code { background: var(--panel); border-radius: 4px; padding: 1px 5px; font-size: .92em; }
  .tablewrap { overflow-x: auto; margin: 12px 0; }
  table.md { border-collapse: collapse; font-size: 14px; min-width: 100%; }
  table.md th { text-align: left; font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); padding: 8px 12px; border-bottom: 2px solid var(--line); white-space: nowrap; }
  table.md td { padding: 9px 12px; border-bottom: 1px solid var(--line); vertical-align: top; }
  table.md tr:last-child td { border-bottom: none; }
`;

const TAB_JS = `
  function tab(i, el) {
    document.querySelectorAll('.tabbar button').forEach(function (b, j) { b.classList.toggle('active', j === i); });
    document.querySelectorAll('.tabpanel').forEach(function (p, j) { p.classList.toggle('active', j === i); });
  }
`;

// The view-model is model-authored, so its shape can slip. Coerce every
// optional collection to the type the renderers expect — a wrong type must
// degrade that block, never crash the page.
function normalizeViewModel(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const arr = (v) => (Array.isArray(v) ? v : []);
  const items = (v) => arr(v).filter((e) => e && typeof e === 'object');
  const f =
    raw.findings && typeof raw.findings === 'object' ? raw.findings : {};
  return {
    at_a_glance: arr(raw.at_a_glance),
    decisions: items(raw.decisions),
    requirements: items(raw.requirements),
    findings: {
      // Entries, not just the collection: a null in any lane would reach
      // renderFindings and throw on f.anchor, costing the whole page.
      code: items(f.code),
      web: items(f.web),
      kb: items(f.kb),
      kb_note: typeof f.kb_note === 'string' ? f.kb_note : '',
    },
    diagram:
      raw.diagram && typeof raw.diagram === 'object' ? raw.diagram : null,
  };
}

function render(md, rawVm) {
  const vm = normalizeViewModel(rawVm);
  const spec = parseSpec(md);

  const isRequirementSection = (section) =>
    /requirement/i.test(section.title) ||
    section.subs.some((sub) => parseBody(sub.body).criteria.length > 0);

  const requirementSubs = [];
  const genericSections = [];
  let scopeSection = null;
  for (const section of spec.sections) {
    if (/scope/i.test(section.title) && section.subs.length) {
      scopeSection = section;
    } else if (isRequirementSection(section)) {
      // Prefer explicit ### subsections; fall back to splitting flat bullets so
      // the template's own shape gets requirement cards — and the view-model
      // enrichment that rides on them — rather than plain text. If neither
      // yields a unit, the section still renders generically below: showing it
      // unenriched beats dropping it.
      const subs = section.subs.length
        ? section.subs.map((sub, idx) =>
            idx === 0 ? { ...sub, lead: section.body } : sub
          )
        : splitFlatRequirements(section);
      if (subs.length) requirementSubs.push(...subs);
      else genericSections.push(section);
    } else if (
      /overview/i.test(section.title) &&
      vm &&
      (vm.at_a_glance || []).length
    ) {
      // Represented by the At-a-glance block; skip the long form.
    } else {
      genericSections.push(section);
    }
  }

  const knownAnchors = new Set(requirementSubs.map((s) => anchorFor(s.title)));

  let total = 0;
  let done = 0;
  for (const section of spec.sections) {
    for (const body of [section.body, ...section.subs.map((s) => s.body)]) {
      for (const c of parseBody(body).criteria) {
        total++;
        if (c.checked) done++;
      }
    }
  }
  const pct = total ? Math.round((done / total) * 100) : 0;

  const status = spec.meta['Status'] || '';
  const metaBits = Object.entries(spec.meta)
    .filter(([k]) => k !== 'Status')
    .map(([k, v]) => `${inline(k)}: ${inline(v)}`)
    .join(' &nbsp;·&nbsp; ');

  const glance =
    vm && (vm.at_a_glance || []).length
      ? `<h2 id="glance">At a glance</h2>
<div class="glance"><ul>${vm.at_a_glance.map((b) => `<li>${inline(b)}</li>`).join('\n')}</ul></div>`
      : '';

  const hash = crypto
    .createHash('sha256')
    .update(md)
    .digest('hex')
    .slice(0, 12);
  const today = new Date().toISOString().slice(0, 10);

  const inner = `<main>
<h1>${inline(spec.title)}</h1>
${metaBits ? `<div class="meta">${metaBits}</div>` : ''}
<div class="statusbar">
  ${status ? `<span class="status-chip">${inline(status)}</span>` : ''}
  ${total ? `<span class="progress">Verification: <span class="bar"><i style="width:${pct}%"></i></span> ${done} of ${total} criteria verified</span>` : ''}
</div>
${glance}
${renderDecisions(vm)}
${renderDiagram(vm)}
${renderFindings(vm, knownAnchors)}
${requirementSubs.length ? '<h2>Requirements</h2>' : ''}
${requirementSubs.map((sub) => renderRequirement(sub, vm)).join('\n')}
${scopeSection ? renderScope(scopeSection) : ''}
${genericSections.map((s) => renderGenericSection(s)).join('\n')}
<footer>
  This page is a <strong>review lens</strong> — the canonical, normative contract is <code>functional-spec.md</code> in this directory; approvals bind to it, and the technical detail behind the findings lives in <code>research-notes.md</code>.<br>
  Generated ${today} from functional-spec.md (${esc(hash)})${status ? `, status <em>${inline(status)}</em>` : ''}${total ? ` — ${total} criteria, ${done} verified` : ''}. Rendered by AWOS (/awos:spec).
</footer>
</main>
<script>${TAB_JS}</script>`;

  return {
    title: spec.title,
    page: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(spec.title)}</title>
<style>${CSS}</style>
</head>
<body>
${inner}
</body>
</html>
`,
    // Page content without the document skeleton, for hosts that wrap it in
    // their own (e.g. publishing as a claude.ai artifact). The <title> is
    // kept — the artifact pipeline reads it for the page name.
    fragment: `<title>${esc(spec.title)}</title>
<style>${CSS}</style>
${inner}
`,
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function main() {
  const args = process.argv.slice(2);
  let artifactPath = null;
  const flagIdx = args.indexOf('--artifact');
  if (flagIdx !== -1) {
    artifactPath = args[flagIdx + 1];
    args.splice(flagIdx, 2);
    if (!artifactPath) {
      console.error('--artifact requires an output path');
      process.exit(2);
    }
  }
  const [specDir, vmPath] = args;
  if (!specDir) {
    console.error(
      'Usage: node render-spec.mjs <spec-dir> [view-model.json] [--artifact <fragment-out>]'
    );
    process.exit(2);
  }
  const mdPath = path.join(specDir, 'functional-spec.md');
  const md = fs.readFileSync(mdPath, 'utf8');

  let vm = {};
  if (vmPath) {
    try {
      vm = JSON.parse(fs.readFileSync(vmPath, 'utf8'));
    } catch (err) {
      console.error(
        `view-model unreadable (${err.message}) — rendering generically`
      );
      vm = {};
    }
  }

  const out = render(md, vm);
  const outPath = path.join(specDir, 'functional-spec.html');
  if (
    artifactPath &&
    [path.resolve(mdPath), path.resolve(outPath)].includes(
      path.resolve(artifactPath)
    )
  ) {
    console.error(
      '--artifact must not target functional-spec.md or functional-spec.html — the fragment would overwrite a canonical file'
    );
    process.exit(2);
  }
  fs.writeFileSync(outPath, out.page);
  console.log(outPath);
  if (artifactPath) {
    fs.writeFileSync(artifactPath, out.fragment);
    console.log(artifactPath);
  }
}

main();
