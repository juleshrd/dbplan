/* dbplan map page. Plain names first, technical detail one click away.
   All data from plan.json goes into the DOM through textContent only. */
(() => {
'use strict';

/* ---------------------------------------------------------------- helpers */

const $ = (sel, root = document) => root.querySelector(sel);
const SVGNS = 'http://www.w3.org/2000/svg';

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function svgEl(tag, attrs) {
  const e = document.createElementNS(SVGNS, tag);
  if (attrs) for (const k in attrs) e.setAttribute(k, attrs[k]);
  return e;
}
function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem(key); return v == null ? fallback : v; }
    catch (e) { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* private mode, file://, ... */ }
  },
};

function copyText(text, btn) {
  const done = () => {
    if (!btn) return;
    const old = btn.textContent;
    btn.textContent = 'Copied';
    setTimeout(() => { btn.textContent = old; }, 1400);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
  } else fallbackCopy(text, done);
}
function fallbackCopy(text, done) {
  const ta = el('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.className = 'sr-only';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); } catch (e) { /* nothing else to try */ }
  ta.remove();
  done();
}

function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
function low(s) { return s ? s.charAt(0).toLowerCase() + s.slice(1) : s; }

function singular(w) {
  const parts = String(w).split(' ');
  let s = parts[parts.length - 1];
  if (/sses$/i.test(s)) s = s.slice(0, -2);
  else if (/ies$/i.test(s) && s.length > 3) s = s.slice(0, -3) + 'y';
  else if (/(x|z|ch|sh)es$/i.test(s)) s = s.slice(0, -2);
  else if (/s$/i.test(s) && !/ss$/i.test(s) && !/us$/i.test(s) && !/is$/i.test(s)) s = s.slice(0, -1);
  parts[parts.length - 1] = s;
  return parts.join(' ');
}
function plural(w) {
  const parts = String(w).split(' ');
  let p = parts[parts.length - 1];
  if (/[^aeiou]y$/i.test(p)) p = p.slice(0, -1) + 'ies';
  else if (/(s|x|z|ch|sh)$/i.test(p)) p = p + 'es';
  else p = p + 's';
  parts[parts.length - 1] = p;
  return parts.join(' ');
}
function humanize(name) {
  const s = String(name).replace(/^.*\./, '').replace(/[_-]+/g, ' ');
  return cap(s);
}
function fmtRows(n) {
  if (n == null) return null;
  if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
  if (n >= 10000) return Math.round(n / 1000) + 'k';
  return String(n);
}
function debounce(fn, ms) {
  let t = null;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}
function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

/* ---------------------------------------------------------------- plan */

let plan = null;
try { plan = JSON.parse($('#plan').textContent); } catch (e) { plan = null; }

const canvas = $('#canvas');
const layer = $('#layer');
const cardsEl = $('#cards');
const roomsEl = $('#rooms');
const calloutsEl = $('#callouts');
const edgesSvg = $('#edges');
const panelEl = $('#panel');
const askPanelEl = $('#ask-panel');

if (!plan || !Array.isArray(plan.tables)) {
  const empty = $('#canvas-empty');
  empty.hidden = false;
  empty.appendChild(el('h2', null, 'This map could not be read'));
  empty.appendChild(el('p', null, 'The plan data in this page is missing or broken. Rebuild the map with node dbplan/build.mjs.'));
  document.documentElement.dataset.ready = 'true';
  return;
}

const meta = plan.meta || {};
const tables = plan.tables;
const areas = Array.isArray(plan.areas) ? plan.areas : [];
const relations = Array.isArray(plan.relations) ? plan.relations : [];
const findings = Array.isArray(plan.health) ? plan.health : [];
const checks = Array.isArray(plan.checks) ? plan.checks : [];
const drifts = Array.isArray(plan.drift) ? plan.drift : [];
const journeys = Array.isArray(plan.journeys) ? plan.journeys : [];
const tour = Array.isArray(plan.tour) ? plan.tour : [];
const functions_ = Array.isArray(plan.functions) ? plan.functions : [];
const enums = Array.isArray(plan.enums) ? plan.enums : [];

const byId = new Map(tables.map(t => [t.id, t]));
const areaById = new Map(areas.map(a => [a.id, a]));
const areaOfTable = new Map();
for (const a of areas) for (const tid of (a.tables || [])) areaOfTable.set(tid, a.id);
const relsOut = new Map();
const relsIn = new Map();
function push(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}
for (const r of relations) {
  push(relsOut, r.from, r);
  push(relsIn, r.to, r);
}
const findingsByTable = new Map();
for (const f of findings) if (f.table) push(findingsByTable, f.table, f);
const enumById = new Map(enums.map(e => [e.id, e]));

const tokenMeta = $('meta[name="dbplan-token"]');
const token = tokenMeta ? (tokenMeta.getAttribute('content') || '') : '';
const isFile = location.protocol === 'file:';
const served = !isFile && !!token;
const exported = !!meta.exported;

function label(t) { return t.label || humanize(t.name); }
function realName(t) { return t.schema && t.schema !== 'public' && t.schema !== 'main' && t.schema !== 'dbo' ? t.schema + '.' + t.name : t.name; }
function activeFindings(t) { return (findingsByTable.get(t.id) || []).filter(f => !state.dismissed.has(f.id)); }

/* ---------------------------------------------------------------- state */

function defaultView() {
  if (areas.length > 1) return { kind: 'overview', area: null };
  if (areas.length === 1) return { kind: 'area', area: areas[0].id };
  return { kind: 'all', area: null };
}

const state = {
  view: { kind: 'init', area: null },
  sel: null,
  selArea: null,
  mode: store.get('dbplan.mode', 'simple') === 'developer' ? 'developer' : 'simple',
  panel: null,
  impact: null,
  expanded: new Set(),
  dismissed: new Set(),
  player: null,
  callouts: [],
  ask: { history: [], busy: false, tables: [], available: false, lastQuestion: '', ctrl: null },
  search: { items: [], active: 0 },
  transform: { x: 0, y: 0, k: 1 },
  autoFit: true,
  layout: null,
  renderSeq: 0,
};
try { state.dismissed = new Set(JSON.parse(store.get('dbplan.dismissed', '[]') || '[]')); } catch (e) { state.dismissed = new Set(); }

let suppressHash = false;
let ready = false;
let cardEls = new Map();
let edgeEls = new Map();
let edgeData = new Map();
let animTimer = null;

/* ---------------------------------------------------------------- hash routing */

function hashFor() {
  const p = new URLSearchParams();
  p.set('view', state.view.kind === 'init' ? defaultView().kind : state.view.kind);
  if (state.view.kind === 'area' && state.view.area) p.set('area', state.view.area);
  if (state.sel) p.set('sel', state.sel);
  return '#' + p.toString();
}

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const p = new URLSearchParams(raw);
  const kind = p.get('view');
  let view = defaultView();
  if (kind === 'all') view = { kind: 'all', area: null };
  else if (kind === 'recent') view = { kind: 'recent', area: null };
  else if (kind === 'overview' && areas.length > 1) view = { kind: 'overview', area: null };
  else if (kind === 'area' && areaById.has(p.get('area'))) view = { kind: 'area', area: p.get('area') };
  const sel = p.get('sel');
  return { view, sel: sel && byId.has(sel) ? sel : null };
}

function navigate(fn) {
  const before = state.view.kind + '/' + state.view.area;
  fn(state);
  const after = state.view.kind + '/' + state.view.area;
  if (before !== after) { state.autoFit = true; state.impact = null; state.callouts = []; }
  const h = hashFor();
  if (location.hash !== h) { suppressHash = true; location.hash = h; }
  renderAll();
}

function applyHash() {
  const parsed = parseHash();
  const viewChanged = parsed.view.kind !== state.view.kind || parsed.view.area !== state.view.area;
  const selChanged = parsed.sel !== state.sel;
  state.view = parsed.view;
  state.sel = parsed.sel;
  if (viewChanged) {
    state.autoFit = true;
    state.impact = null;
    state.callouts = [];
    if (state.panel && state.panel.kind === 'table') state.panel = state.sel ? { kind: 'table', id: state.sel } : null;
    renderAll();
    return;
  }
  if (selChanged) {
    if (state.panel && state.panel.kind === 'table') state.panel = state.sel ? { kind: 'table', id: state.sel } : null;
    applyHighlight();
    renderPanel();
    renderBreadcrumb();
    renderCallouts();
  }
}

window.addEventListener('hashchange', () => {
  if (suppressHash) { suppressHash = false; return; }
  applyHash();
});

/* ---------------------------------------------------------------- theme and mode */

function setTheme(theme, persist = true) {
  document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'light';
  if (persist) store.set('dbplan.theme', document.documentElement.dataset.theme);
  const btn = $('#btn-theme');
  if (btn) btn.setAttribute('aria-label', document.documentElement.dataset.theme === 'dark' ? 'Switch to paper' : 'Switch to blueprint');
}
function initialTheme() {
  const stored = store.get('dbplan.theme', null);
  if (stored === 'dark' || stored === 'light') return stored;
  try { return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; }
  catch (e) { return 'light'; }
}
function setMode(mode, persist = true) {
  state.mode = mode === 'developer' ? 'developer' : 'simple';
  if (persist) store.set('dbplan.mode', state.mode);
  for (const b of document.querySelectorAll('#mode-switch button')) {
    b.setAttribute('aria-pressed', b.dataset.mode === state.mode ? 'true' : 'false');
  }
  const menuSeg = $('#menu-pop .segmented');
  if (menuSeg) for (const b of menuSeg.querySelectorAll('button')) {
    b.setAttribute('aria-pressed', b.dataset.mode === state.mode ? 'true' : 'false');
  }
}

/* ---------------------------------------------------------------- transform: pan and zoom */

function applyTransform(anim) {
  const t = state.transform;
  layer.style.transform = 'translate(' + t.x + 'px, ' + t.y + 'px) scale(' + t.k + ')';
  const grid = 24 * t.k;
  canvas.style.backgroundSize = grid + 'px ' + grid + 'px';
  canvas.style.backgroundPosition = t.x + 'px ' + t.y + 'px';
  // below this spacing the dots read as noise, not paper
  canvas.style.backgroundImage = grid < 6 ? 'none' : '';
  if (anim) {
    layer.classList.add('anim');
    clearTimeout(animTimer);
    animTimer = setTimeout(() => layer.classList.remove('anim'), 240);
  } else {
    layer.classList.remove('anim');
  }
}

function zoomAt(px, py, factor, anim) {
  const t = state.transform;
  const k2 = clamp(t.k * factor, 0.1, 2.5);
  if (k2 === t.k) return;
  t.x = px - (px - t.x) * (k2 / t.k);
  t.y = py - (py - t.y) * (k2 / t.k);
  t.k = k2;
  applyTransform(anim);
}

function panBy(dx, dy) {
  state.transform.x += dx;
  state.transform.y += dy;
  applyTransform(false);
}

function fitView(anim) {
  const L = state.layout;
  if (!L || !L.w || !L.h) return;
  const vw = canvas.clientWidth;
  const vh = canvas.clientHeight;
  if (!vw || !vh) return;
  const minK = vw < 720 ? 0.3 : 0.1;
  const k = clamp(Math.min((vw - 96) / L.w, (vh - 96) / L.h), minK, 1.1);
  state.transform = { x: (vw - L.w * k) / 2, y: (vh - L.h * k) / 2, k };
  applyTransform(anim);
}

function centerOnTable(id) {
  const L = state.layout;
  if (!L) return;
  const p = L.positions.get('n:' + id);
  if (!p) return;
  const vw = canvas.clientWidth;
  const vh = canvas.clientHeight;
  const k = clamp(Math.max(state.transform.k, 0.85), 0.1, 1.3);
  state.transform = {
    x: vw / 2 - (p.x + p.w / 2) * k,
    y: vh / 2 - (p.y + Math.min(p.h, 200) / 2) * k,
    k,
  };
  applyTransform(true);
}

/* pointer pan and pinch */
const pointers = new Map();
let pinchDist = 0;

canvas.addEventListener('pointerdown', (e) => {
  if (e.target.closest('.card, .room-label, .view-switch, .zoom-controls, .ask-bar, .player, button, input, a')) return;
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  state.autoFit = false;
  layer.classList.remove('anim');
  if (pointers.size === 2) {
    const [a, b] = Array.from(pointers.values());
    pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
  }
});
canvas.addEventListener('pointermove', (e) => {
  const prev = pointers.get(e.pointerId);
  if (!prev) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 1) {
    panBy(e.clientX - prev.x, e.clientY - prev.y);
  } else if (pointers.size === 2) {
    const [a, b] = Array.from(pointers.values());
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    const rect = canvas.getBoundingClientRect();
    const mx = (a.x + b.x) / 2 - rect.left;
    const my = (a.y + b.y) / 2 - rect.top;
    if (pinchDist > 0 && dist > 0) zoomAt(mx, my, dist / pinchDist, false);
    pinchDist = dist;
  }
});
function endPointer(e) {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinchDist = 0;
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  state.autoFit = false;
  const rect = canvas.getBoundingClientRect();
  if (e.ctrlKey || e.metaKey) {
    zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.pow(1.0018, -e.deltaY), false);
  } else {
    panBy(-e.deltaX, -e.deltaY);
  }
}, { passive: false });

canvas.addEventListener('keydown', (e) => {
  const step = 80;
  if (e.key === 'ArrowLeft') { panBy(step, 0); e.preventDefault(); }
  else if (e.key === 'ArrowRight') { panBy(-step, 0); e.preventDefault(); }
  else if (e.key === 'ArrowUp') { panBy(0, step); e.preventDefault(); }
  else if (e.key === 'ArrowDown') { panBy(0, -step); e.preventDefault(); }
  else if (e.key === '0') { state.autoFit = true; fitView(true); e.preventDefault(); }
  else if (e.key === '+' || e.key === '=') { zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1.25, true); e.preventDefault(); }
  else if (e.key === '-' || e.key === '_') { zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 0.8, true); e.preventDefault(); }
});

$('#zoom-in').addEventListener('click', () => { state.autoFit = false; zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1.25, true); });
$('#zoom-out').addEventListener('click', () => { state.autoFit = false; zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 0.8, true); });
$('#zoom-fit').addEventListener('click', () => { state.autoFit = true; fitView(true); });

window.addEventListener('resize', debounce(() => { if (state.autoFit) fitView(false); }, 150));

/* ---------------------------------------------------------------- view spec */

function viewIncludes(id) {
  const v = state.view;
  const t = byId.get(id);
  if (!t) return false;
  if (v.kind === 'all') return true;
  if (v.kind === 'recent') return !!t.recent;
  if (v.kind === 'area') {
    if (areaOfTable.get(id) === v.area) return true;
    return (relsOut.get(id) || []).some(r => areaOfTable.get(r.to) === v.area)
      || (relsIn.get(id) || []).some(r => areaOfTable.get(r.from) === v.area);
  }
  return false;
}

function keyColumns(t) {
  const pk = new Set(t.primaryKey || []);
  const scored = (t.columns || []).map((c, i) => {
    let s = 10;
    if (pk.has(c.name) || c.primaryKey) s = 100;
    else if (c.foreignKey) s = 80;
    else if (c.unique) s = 60;
    else if (c.enum) s = 40;
    return { c, s, i };
  });
  scored.sort((a, b) => (b.s - a.s) || (a.i - b.i));
  return scored.map(x => x.c);
}

function tag(text, cls) {
  return el('span', 'tag ' + (cls || 'plain'), text);
}

function tableCard(t, opts) {
  opts = opts || {};
  const ghost = !!opts.ghost;
  const card = el('div', 'card'
    + (t.kind === 'view' || t.kind === 'materialized_view' ? ' view' : '')
    + (t.external ? ' external' : '')
    + (ghost ? ' ghost' : ''));
  card.setAttribute('data-testid', 'table-card');
  card.setAttribute('data-table', t.id);
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  const bits = [label(t)];
  if (t.kind === 'view') bits.push('view');
  if (t.external) bits.push('external');
  const af = activeFindings(t);
  if (af.length) bits.push(af.length + (af.length === 1 ? ' issue' : ' issues'));
  if (t.recent) bits.push(t.recent.change === 'new' ? 'new' : 'changed');
  card.setAttribute('aria-label', bits.join(', ') + '. Open details.');

  if (state.mode === 'developer') {
    const l = el('span', 'card-label', realName(t));
    l.style.fontFamily = 'var(--mono)';
    l.style.fontSize = '13px';
    card.appendChild(l);
    card.appendChild(el('span', 'card-real', label(t)));
  } else {
    card.appendChild(el('span', 'card-label', label(t)));
    card.appendChild(el('span', 'card-real', realName(t)));
  }
  if (!ghost && t.summary) card.appendChild(el('span', 'card-summary', t.summary));
  if (!ghost && state.view.kind === 'recent' && t.recent && t.recent.note) {
    card.appendChild(el('span', 'card-note', t.recent.note));
  }

  if (!ghost) {
    const cols = keyColumns(t);
    const shown = state.expanded.has(t.id) ? cols : cols.slice(0, 5);
    if (shown.length) {
      const list = el('div', 'card-cols');
      const pk = new Set(t.primaryKey || []);
      for (const c of shown) {
        const row = el('div', 'card-col');
        const isPk = pk.has(c.name) || c.primaryKey;
        const flag = el('span', 'col-flag ' + (isPk ? 'pk' : c.foreignKey ? 'fk' : c.unique ? 'uq' : 'none'));
        if (!isPk && !c.foreignKey && !c.unique) flag.style.visibility = 'hidden';
        row.appendChild(flag);
        if (state.mode === 'developer') {
          const name = el('span', 'col-text', c.name);
          name.style.fontFamily = 'var(--mono)';
          name.style.fontSize = '12px';
          row.appendChild(name);
          row.appendChild(el('span', 'col-type', c.type));
        } else {
          row.appendChild(el('span', 'col-text', c.description || humanize(c.name)));
        }
        row.title = c.name + ' · ' + c.type;
        list.appendChild(row);
      }
      card.appendChild(list);
      if (!state.expanded.has(t.id) && cols.length > 5) {
        const more = el('button', 'card-more', '+ ' + (cols.length - 5) + ' more');
        more.type = 'button';
        more.addEventListener('click', (e) => {
          e.stopPropagation();
          state.expanded.add(t.id);
          renderCanvas();
        });
        more.addEventListener('keydown', (e) => e.stopPropagation());
        card.appendChild(more);
      } else if (state.expanded.has(t.id) && cols.length > 5) {
        const less = el('button', 'card-more', 'Show less');
        less.type = 'button';
        less.addEventListener('click', (e) => {
          e.stopPropagation();
          state.expanded.delete(t.id);
          renderCanvas();
        });
        card.appendChild(less);
      }
    }
  }

  const foot = el('div', 'card-foot');
  const files = new Set((t.usedBy || []).map(u => u.file));
  if (files.size) foot.appendChild(el('span', 'foot-item', 'Used by ' + files.size + (files.size === 1 ? ' file' : ' files')));
  const af2 = activeFindings(t);
  if (af2.length) {
    const high = af2.some(f => f.severity === 'high');
    const med = af2.some(f => f.severity === 'medium');
    foot.appendChild(el('span', 'foot-item ' + (high ? 'issues-high' : med ? 'issues-medium' : ''),
      af2.length + (af2.length === 1 ? ' issue' : ' issues')));
  }
  if (t.recent) foot.appendChild(tag(t.recent.change === 'new' ? 'New' : 'Changed', 'green'));
  if (t.kind === 'view' || t.kind === 'materialized_view') foot.appendChild(tag('View', 'plain'));
  if (t.external) foot.appendChild(el('span', 'foot-item', 'External'));
  if (!foot.childNodes.length) foot.appendChild(el('span', 'foot-item', (t.columns || []).length + ' columns'));
  card.appendChild(foot);

  card.addEventListener('click', () => selectTable(t.id));
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectTable(t.id); }
  });
  return card;
}

function areaCard(a) {
  const card = el('div', 'card area-card');
  card.setAttribute('data-testid', 'area-card');
  card.setAttribute('data-area', a.id);
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  const ts = (a.tables || []).map(id => byId.get(id)).filter(Boolean);
  const af = ts.reduce((n, t) => n + activeFindings(t).length, 0);
  const high = ts.some(t => activeFindings(t).some(f => f.severity === 'high'));
  const med = ts.some(t => activeFindings(t).some(f => f.severity === 'medium'));
  const changed = ts.filter(t => t.recent).length;
  card.setAttribute('aria-label', 'Area ' + a.name + ', ' + ts.length + ' tables'
    + (af ? ', ' + af + ' issues' : '') + '. Press Enter to open the area.');
  card.appendChild(el('span', 'card-label', a.name));
  if (a.summary) card.appendChild(el('span', 'card-summary', a.summary));
  const stats = el('div', 'area-stats');
  stats.appendChild(el('span', null, ts.length + (ts.length === 1 ? ' table' : ' tables')));
  if (af) stats.appendChild(el('span', high ? 'issues-high' : med ? 'issues-medium' : '', af + (af === 1 ? ' issue' : ' issues')));
  if (changed) stats.appendChild(el('span', 'changed', changed + ' changed'));
  card.appendChild(stats);
  card.appendChild(el('div', 'area-open-hint', 'Double-click or press Enter to open'));
  card.addEventListener('click', () => {
    state.selArea = a.id;
    openPanel({ kind: 'area', id: a.id });
    applyHighlight();
  });
  card.addEventListener('dblclick', () => openArea(a.id));
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openArea(a.id); }
  });
  return card;
}

function roomLabelEl(room) {
  const d = el('div', 'room-label' + (room.muted ? ' muted' : ''));
  d.setAttribute('data-testid', 'room');
  d.setAttribute('data-area', room.id);
  d.appendChild(el('span', 'room-name', room.name));
  if (room.summary) d.appendChild(el('span', 'room-summary', room.summary));
  if (!room.muted) {
    d.setAttribute('role', 'button');
    d.tabIndex = 0;
    d.setAttribute('aria-label', 'Open area ' + room.name);
    d.addEventListener('click', () => openArea(room.id));
    d.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openArea(room.id); }
    });
  }
  return d;
}

/* Builds the cards, rooms and edges for the current view. */
function buildViewSpec() {
  const spec = { rooms: [], loose: [], edges: [], cards: [] };
  const v = state.view;
  const addCard = (key, el2, extra) => {
    const c = Object.assign({ key, el: el2, w: 260, h: 100 }, extra);
    spec.cards.push(c);
    return c;
  };
  const addEdge = (key, fromKey, toKey, rel, opts) => {
    spec.edges.push(Object.assign({ key, fromKey, toKey, rel, from: rel ? rel.from : null, to: rel ? rel.to : null,
      label: rel ? (rel.label || '') : '', cls: '', alwaysLabel: false }, opts));
  };

  if (v.kind === 'overview') {
    for (const a of areas) {
      const card = areaCard(a);
      const c = addCard('area:' + a.id, card, { w: 300, area: a.id });
      spec.loose.push(c);
    }
    const agg = new Map();
    for (const r of relations) {
      const fa = areaOfTable.get(r.from);
      const ta = areaOfTable.get(r.to);
      if (!fa || !ta || fa === ta) continue;
      const key = fa < ta ? fa + '>' + ta : ta + '>' + fa;
      agg.set(key, (agg.get(key) || 0) + 1);
    }
    for (const [key, n] of agg) {
      const parts = key.split('>');
      addEdge('e:area:' + key, 'area:' + parts[0], 'area:' + parts[1], null,
        { label: n + (n === 1 ? ' link' : ' links'), alwaysLabel: true, aggFrom: parts[0], aggTo: parts[1] });
    }
    return spec;
  }

  if (v.kind === 'recent') {
    for (const t of tables) {
      if (!t.recent) continue;
      const card = tableCard(t);
      const c = addCard('n:' + t.id, card, { table: t.id });
      spec.loose.push(c);
    }
    for (const r of relations) {
      const a = byId.get(r.from);
      const b = byId.get(r.to);
      if (!a || !b || !a.recent || !b.recent) continue;
      addEdge('e:' + r.id, 'n:' + r.from, 'n:' + r.to, r, edgeOpts(r));
    }
    return spec;
  }

  if (v.kind === 'area') {
    const area = areaById.get(v.area);
    if (!area) return spec;
    const room = { key: 'room:' + area.id, id: area.id, name: area.name, summary: area.summary, children: [], muted: false };
    for (const tid of (area.tables || [])) {
      const t = byId.get(tid);
      if (!t) continue;
      const card = tableCard(t);
      room.children.push(addCard('n:' + t.id, card, { table: t.id }));
    }
    if (room.children.length) spec.rooms.push(room);
    const ghostIds = new Set();
    for (const tid of (area.tables || [])) {
      for (const r of (relsOut.get(tid) || [])) if (areaOfTable.get(r.to) !== v.area && byId.has(r.to)) ghostIds.add(r.to);
      for (const r of (relsIn.get(tid) || [])) if (areaOfTable.get(r.from) !== v.area && byId.has(r.from)) ghostIds.add(r.from);
    }
    for (const gid of ghostIds) {
      const t = byId.get(gid);
      const card = tableCard(t, { ghost: true });
      const c = addCard('n:' + t.id, card, { table: t.id, ghost: true, w: 180 });
      spec.loose.push(c);
    }
    for (const r of relations) {
      const fromIn = areaOfTable.get(r.from) === v.area;
      const toIn = areaOfTable.get(r.to) === v.area;
      if (!fromIn && !toIn) continue;
      if (!byId.has(r.from) || !byId.has(r.to)) continue;
      if (!fromIn && !ghostIds.has(r.from)) continue;
      if (!toIn && !ghostIds.has(r.to)) continue;
      addEdge('e:' + r.id, 'n:' + r.from, 'n:' + r.to, r, edgeOpts(r));
    }
    return spec;
  }

  // all tables
  const external = { key: 'room:external', id: 'external', name: 'External', summary: 'Kept outside this project, for example by Supabase.', children: [], muted: true };
  for (const a of areas) {
    const room = { key: 'room:' + a.id, id: a.id, name: a.name, summary: a.summary, children: [], muted: false };
    for (const tid of (a.tables || [])) {
      const t = byId.get(tid);
      if (!t) continue;
      const card = tableCard(t);
      const c = addCard('n:' + t.id, card, { table: t.id });
      if (t.external) external.children.push(c);
      else room.children.push(c);
    }
    if (room.children.length) spec.rooms.push(room);
  }
  if (external.children.length) spec.rooms.push(external);
  const orphan = { key: 'room:other', id: 'other', name: 'Everything else', summary: '', children: [], muted: false };
  for (const t of tables) {
    if (areaOfTable.has(t.id) || t.external) continue;
    const card = tableCard(t);
    orphan.children.push(addCard('n:' + t.id, card, { table: t.id }));
  }
  if (orphan.children.length) spec.rooms.push(orphan);
  for (const r of relations) {
    if (!byId.has(r.from) || !byId.has(r.to)) continue;
    addEdge('e:' + r.id, 'n:' + r.from, 'n:' + r.to, r, edgeOpts(r));
  }
  return spec;
}

function edgeOpts(r) {
  const opts = { cls: '', alwaysLabel: false };
  if (r.kind === 'reads') opts.cls = 'dotted';
  else if (r.inferred) opts.cls = 'dashed';
  return opts;
}

/* ---------------------------------------------------------------- ELK layout */

const ELK_BASE = {
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.spacing.nodeNode': '32',
  'elk.layered.spacing.nodeNodeBetweenLayers': '64',
  'elk.layered.spacing.edgeNodeBetweenLayers': '24',
  'elk.padding': '[top=48,left=48,right=48,bottom=48]',
};
const ROOM_PADDING = '[top=76,left=28,right=28,bottom=28]';

let elk = null;
try { if (typeof ELK === 'function') elk = new ELK(); } catch (e) { elk = null; }

function buildElkGraph(spec) {
  const children = [];
  for (const room of spec.rooms) {
    children.push({
      id: room.key,
      layoutOptions: { 'elk.padding': ROOM_PADDING },
      children: room.children.map(c => ({ id: c.key, width: c.w, height: c.h })),
    });
  }
  for (const c of spec.loose) children.push({ id: c.key, width: c.w, height: c.h });
  const direction = canvas.clientWidth > 0 && canvas.clientWidth < 720 ? 'DOWN' : 'RIGHT';
  return {
    id: 'root',
    layoutOptions: Object.assign({}, ELK_BASE, { 'elk.direction': direction }),
    children,
    edges: spec.edges.map(e => ({ id: e.key, sources: [e.fromKey], targets: [e.toKey] })),
  };
}

function fallbackLayout(spec) {
  const positions = new Map();
  let y = 40;
  let maxX = 0;
  const place = (c, x, yy) => { positions.set(c.key, { x, y: yy, w: c.w, h: c.h }); maxX = Math.max(maxX, x + c.w); };
  for (const room of spec.rooms) {
    let x = 40;
    let rowH = 0;
    const roomY = y;
    for (const c of room.children) {
      if (x + c.w > 40 + 3 * 292) { x = 40; y += rowH + 24; rowH = 0; }
      place(c, x, y + 64);
      x += c.w + 32;
      rowH = Math.max(rowH, c.h);
    }
    y += rowH + 64 + 40;
    positions.set(room.key, { x: 40, y: roomY, w: Math.min(Math.max(maxX - 40, 292), 3 * 292 + 56), h: y - roomY - 40 });
  }
  for (const c of spec.loose) { place(c, 40, y); y += c.h + 24; }
  const edges = new Map();
  for (const e of spec.edges) {
    const a = positions.get(e.fromKey);
    const b = positions.get(e.toKey);
    if (!a || !b) continue;
    edges.set(e.key, [{ startPoint: { x: a.x + a.w, y: a.y + a.h / 2 }, endPoint: { x: b.x, y: b.y + b.h / 2 }, bendPoints: [] }]);
  }
  return { width: Math.max(maxX + 40, 800), height: y + 40, positions, edges };
}

function walkPositions(node, ox, oy, out) {
  const x = ox + (node.x || 0);
  const y = oy + (node.y || 0);
  out.set(node.id, { x, y, w: node.width || 0, h: node.height || 0 });
  for (const c of (node.children || [])) walkPositions(c, x, y, out);
}

function collectEdges(node, positions, out) {
  for (const e of (node.edges || [])) {
    const cont = e.container ? positions.get(e.container) : null;
    const cx = cont ? cont.x : 0;
    const cy = cont ? cont.y : 0;
    const sections = (e.sections || []).map(s => ({
      startPoint: { x: s.startPoint.x + cx, y: s.startPoint.y + cy },
      endPoint: { x: s.endPoint.x + cx, y: s.endPoint.y + cy },
      bendPoints: (s.bendPoints || []).map(b => ({ x: b.x + cx, y: b.y + cy })),
    }));
    if (sections.length) out.set(e.id, sections);
  }
  for (const c of (node.children || [])) collectEdges(c, positions, out);
}

/* ---------------------------------------------------------------- edge drawing */

function sectionsToPoints(sections) {
  const pts = [];
  for (const s of sections) {
    if (!pts.length) pts.push(s.startPoint);
    for (const b of (s.bendPoints || [])) pts.push(b);
    pts.push(s.endPoint);
  }
  return pts;
}

function pointsToPath(pts) {
  if (!pts.length) return '';
  let d = 'M' + pts[0].x + ' ' + pts[0].y;
  for (let i = 1; i < pts.length; i++) d += 'L' + pts[i].x + ' ' + pts[i].y;
  return d;
}

function unit(from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: dx / len, y: dy / len };
}

function drawEndMarkers(g, end, dir, kind) {
  const px = -dir.y;
  const py = dir.x;
  const P = (along, perp) => ({ x: end.x - dir.x * along + px * perp, y: end.y - dir.y * along + py * perp });
  const line = (a, b) => {
    g.appendChild(svgEl('path', { class: 'edge-mark', d: 'M' + a.x + ' ' + a.y + 'L' + b.x + ' ' + b.y }));
  };
  const circle = (center, r) => {
    g.appendChild(svgEl('circle', { class: 'edge-mark edge-mark-fill', cx: center.x, cy: center.y, r }));
  };
  if (kind === 'many') {
    const c = P(11, 0);
    line(c, P(0, 6));
    line(c, P(0, -6));
  } else if (kind === 'many-optional') {
    circle(P(17, 0), 3.6);
    const c = P(10, 0);
    line(c, P(0, 6));
    line(c, P(0, -6));
  } else if (kind === 'one') {
    line(P(7, 5.5), P(7, -5.5));
  } else if (kind === 'one-optional') {
    circle(P(14, 0), 3.6);
    line(P(7, 5.5), P(7, -5.5));
  } else if (kind === 'reads') {
    circle(P(6, 0), 3.2);
  }
}

function polylineLength(pts) {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return total;
}

function pointAtFraction(pts, f) {
  const total = polylineLength(pts);
  let want = total * f;
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (want <= seg || i === pts.length - 1) {
      const t = seg ? Math.min(1, want / seg) : 0;
      return {
        x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t,
        y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t,
        horizontal: Math.abs(pts[i].x - pts[i - 1].x) >= Math.abs(pts[i].y - pts[i - 1].y),
      };
    }
    want -= seg;
  }
  const last = pts[pts.length - 1];
  return { x: last.x, y: last.y, horizontal: true };
}

function boxesOverlap(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/* Picks a label spot along the polyline that does not sit on a card or
   another label. Returns {x, y, anchor} for the SVG text. */
function placeLabel(pts, text, cardRects, placed) {
  const w = Math.min(200, text.length * 6.4 + 10);
  const h = 16;
  const fractions = [0.5, 0.38, 0.62, 0.28, 0.72, 0.18, 0.82];
  const candidates = [];
  for (const f of fractions) {
    const p = pointAtFraction(pts, f);
    if (p.horizontal) {
      candidates.push({ x: p.x - w / 2, y: p.y - h - 5, w, h, tx: p.x, ty: p.y - 7, anchor: 'middle' });
      candidates.push({ x: p.x - w / 2, y: p.y + 5, w, h, tx: p.x, ty: p.y + 16, anchor: 'middle' });
    } else {
      candidates.push({ x: p.x + 6, y: p.y - h / 2, w, h, tx: p.x + 8, ty: p.y + 4, anchor: 'start' });
      candidates.push({ x: p.x - w - 6, y: p.y - h / 2, w, h, tx: p.x - 8, ty: p.y + 4, anchor: 'end' });
    }
  }
  for (const c of candidates) {
    if (cardRects.some(r => boxesOverlap(c, r))) continue;
    if (placed.some(r => boxesOverlap(c, r))) continue;
    placed.push(c);
    return { x: c.tx, y: c.ty, anchor: c.anchor };
  }
  // nowhere clean: take the middle and stack below any label already there
  const p = pointAtFraction(pts, 0.5);
  const box = { x: p.x - w / 2, y: p.y - h - 5, w, h, tx: p.x, ty: p.y - 7, anchor: 'middle' };
  let guard = 0;
  while (placed.some(r => boxesOverlap(box, r)) && guard < 4) {
    box.y += h + 3;
    box.ty += h + 3;
    guard++;
  }
  placed.push(box);
  return { x: box.tx, y: box.ty, anchor: box.anchor };
}

function drawEdges(spec, laidEdges, positions) {
  clear(edgesSvg);
  const L = state.layout;
  edgesSvg.setAttribute('width', L.w);
  edgesSvg.setAttribute('height', L.h);
  const gEdges = svgEl('g');
  const gRooms = svgEl('g');
  edgeEls = new Map();
  edgeData = new Map();

  // card rectangles labels must not sit on
  const cardRects = [];
  for (const c of spec.cards) {
    const p = positions.get(c.key);
    if (p) cardRects.push({ x: p.x - 4, y: p.y - 4, w: p.w + 8, h: p.h + 8 });
  }
  const placedLabels = [];

  for (const e of spec.edges) {
    const sections = laidEdges.get(e.key);
    if (!sections) continue;
    const pts = sectionsToPoints(sections);
    if (pts.length < 2) continue;
    const g = svgEl('g', { class: 'edge ' + (e.cls || '') });
    g.setAttribute('data-edge', e.key);
    const d = pointsToPath(pts);
    g.appendChild(svgEl('path', { class: 'edge-hit', d }));
    g.appendChild(svgEl('path', { class: 'edge-line', d }));
    const rel = e.rel;
    if (rel) {
      const startDir = unit(pts[1], pts[0]);
      const endDir = unit(pts[pts.length - 2], pts[pts.length - 1]);
      if (rel.kind === 'reads') {
        drawEndMarkers(g, pts[pts.length - 1], endDir, 'reads');
      } else if (rel.kind === 'one-to-one') {
        drawEndMarkers(g, pts[0], startDir, rel.optional ? 'one-optional' : 'one');
        drawEndMarkers(g, pts[pts.length - 1], endDir, 'one');
      } else {
        drawEndMarkers(g, pts[0], startDir, rel.optional ? 'many-optional' : 'many');
        drawEndMarkers(g, pts[pts.length - 1], endDir, rel.optional ? 'one-optional' : 'one');
      }
    }
    if (e.label) {
      const lp = placeLabel(pts, e.label, cardRects, placedLabels);
      const text = svgEl('text', { class: 'edge-label', x: lp.x, y: lp.y, 'text-anchor': lp.anchor });
      text.textContent = e.label;
      g.appendChild(text);
    }
    if (e.alwaysLabel) g.classList.add('show');
    gEdges.appendChild(g);
    edgeEls.set(e.key, g);
    edgeData.set(e.key, e);
  }

  for (const room of spec.rooms) {
    const p = positions.get(room.key);
    if (!p) continue;
    gRooms.appendChild(svgEl('rect', { class: 'room-erase', x: p.x, y: p.y, width: p.w, height: p.h }));
    gRooms.appendChild(svgEl('rect', { class: 'room-outline' + (room.muted ? ' muted' : ''), x: p.x, y: p.y, width: p.w, height: p.h }));
  }
  edgesSvg.appendChild(gEdges);
  edgesSvg.appendChild(gRooms);
}

/* ---------------------------------------------------------------- canvas render */

async function renderCanvas() {
  const seq = ++state.renderSeq;
  const empty = $('#canvas-empty');
  clear(empty);
  empty.hidden = true;
  clear(cardsEl);
  clear(roomsEl);
  clear(calloutsEl);
  clear(edgesSvg);
  cardEls = new Map();
  state.layout = null;

  if (!tables.length) {
    empty.hidden = false;
    empty.appendChild(el('h2', null, 'No tables on this map yet'));
    empty.appendChild(el('p', null, 'Run the scan again once there are schema files, then rebuild the map.'));
    markReady();
    return;
  }
  if (state.view.kind === 'recent' && !tables.some(t => t.recent)) {
    empty.hidden = false;
    empty.appendChild(el('h2', null, 'No recent work'));
    empty.appendChild(el('p', null, 'Recent work appears here after the next round of changes.'));
    markReady();
    return;
  }

  layer.classList.add('measuring');
  const spec = buildViewSpec();
  if (!spec.cards.length) {
    layer.classList.remove('measuring');
    empty.hidden = false;
    empty.appendChild(el('h2', null, 'Nothing to show in this view'));
    markReady();
    return;
  }
  for (const c of spec.cards) cardsEl.appendChild(c.el);
  for (const c of spec.cards) {
    c.w = c.el.offsetWidth || c.w;
    c.h = c.el.offsetHeight || c.h;
  }

  let result = null;
  if (elk) {
    try {
      result = await elk.layout(buildElkGraph(spec));
    } catch (e) {
      result = null;
    }
  }
  if (seq !== state.renderSeq) return;

  let positions;
  let laidEdges;
  let W;
  let H;
  if (result) {
    positions = new Map();
    walkPositions(result, 0, 0, positions);
    laidEdges = new Map();
    collectEdges(result, positions, laidEdges);
    W = result.width;
    H = result.height;
  } else {
    const fb = fallbackLayout(spec);
    positions = fb.positions;
    laidEdges = fb.edges;
    W = fb.width;
    H = fb.height;
  }
  state.layout = { w: W, h: H, positions };
  for (const box of [cardsEl, roomsEl, calloutsEl]) {
    box.style.width = W + 'px';
    box.style.height = H + 'px';
  }

  for (const c of spec.cards) {
    const p = positions.get(c.key);
    if (!p) continue;
    c.el.style.left = p.x + 'px';
    c.el.style.top = p.y + 'px';
    if (c.table) cardEls.set(c.table, c.el);
  }
  for (const room of spec.rooms) {
    const p = positions.get(room.key);
    if (!p) continue;
    const label2 = roomLabelEl(room);
    label2.style.left = (p.x + 14) + 'px';
    label2.style.top = (p.y + 12) + 'px';
    label2.style.maxWidth = Math.max(140, p.w - 28) + 'px';
    roomsEl.appendChild(label2);
  }
  drawEdges(spec, laidEdges, positions);
  layer.classList.remove('measuring');
  applyHighlight();
  renderCallouts();
  if (state.autoFit) fitView(false);
  else applyTransform(false);
  markReady();
}

function markReady() {
  if (ready) return;
  ready = true;
  document.documentElement.dataset.ready = 'true';
}

/* ---------------------------------------------------------------- highlight */

function impactSet(id) {
  const keep = new Set([id]);
  for (const r of (relsIn.get(id) || [])) {
    const from = byId.get(r.from);
    if (!from) continue;
    keep.add(from.id);
    if (from.kind !== 'view') {
      for (const r2 of (relsIn.get(from.id) || [])) {
        const f2 = byId.get(r2.from);
        if (f2 && f2.kind === 'view') keep.add(f2.id);
      }
    }
  }
  return keep;
}

function applyHighlight() {
  const sel = state.sel;
  const impact = state.impact;
  const askIds = new Set(state.ask.tables.map(t => t.id));
  let keep = new Set();
  if (sel) {
    keep.add(sel);
    for (const r of (relsOut.get(sel) || [])) keep.add(r.to);
    for (const r of (relsIn.get(sel) || [])) keep.add(r.from);
  }
  if (impact) keep = impactSet(impact);
  for (const [id, card] of cardEls) {
    card.classList.toggle('selected', id === sel);
    card.classList.toggle('dim', (!!sel || !!impact) && !keep.has(id));
    card.classList.toggle('impact', !!impact && keep.has(id) && id !== impact);
    card.classList.toggle('ask-hit', askIds.has(id));
  }
  for (const [key, g] of edgeEls) {
    const e = edgeData.get(key);
    if (!e) continue;
    const touches = sel && (e.from === sel || e.to === sel);
    const impactTouch = impact && (e.from === impact || e.to === impact || keep.has(e.from) || keep.has(e.to));
    g.classList.toggle('show', !!touches || !!e.alwaysLabel || (!!impact && !!impactTouch));
    g.classList.toggle('dim', (!!sel && !touches) || (!!impact && !impactTouch));
  }
}

/* ---------------------------------------------------------------- callouts */

function renderCallouts() {
  clear(calloutsEl);
  const L = state.layout;
  if (!L) return;
  for (const c of state.callouts) {
    const p = L.positions.get('n:' + c.table);
    if (!p) continue;
    const box = el('div', 'callout');
    box.appendChild(el('div', 'callout-title', c.title || ''));
    if (c.note) box.appendChild(el('div', 'callout-note', c.note));
    if (c.action) box.appendChild(el('div', 'callout-action', c.action));
    let x = p.x + p.w + 16;
    if (x + 240 > L.w) x = Math.max(0, p.x - 240 - 16);
    box.style.left = x + 'px';
    box.style.top = p.y + 'px';
    calloutsEl.appendChild(box);
  }
}

/* ---------------------------------------------------------------- selection and navigation */

function selectTable(id) {
  const t = byId.get(id);
  if (!t) return;
  const needView = !viewIncludes(id);
  state.sel = id;
  state.selArea = null;
  state.impact = null;
  state.panel = { kind: 'table', id };
  if (needView) {
    const area = areaOfTable.get(id);
    if (area) state.view = { kind: 'area', area };
    else state.view = { kind: 'all', area: null };
    state.autoFit = true;
    navigate(() => {});
    return;
  }
  const h = hashFor();
  if (location.hash !== h) { suppressHash = true; location.hash = h; }
  applyHighlight();
  renderPanel();
  renderBreadcrumb();
  renderCallouts();
  panelEl.hidden = false;
  announce(label(t) + ' selected');
}

function openArea(id) {
  if (!areaById.has(id)) return;
  state.selArea = null;
  state.panel = null;
  navigate((s) => { s.view = { kind: 'area', area: id }; s.sel = null; });
}

function openOverview() {
  state.panel = null;
  navigate((s) => { s.view = areas.length > 1 ? { kind: 'overview', area: null } : { kind: 'all', area: null }; s.sel = null; });
}

function openAll() {
  state.panel = null;
  navigate((s) => { s.view = { kind: 'all', area: null }; s.sel = null; });
}

function openRecent() {
  navigate((s) => { s.view = { kind: 'recent', area: null }; s.sel = null; });
  openPanel({ kind: 'recent' });
}

function announce(text) {
  const sr = $('#sr-status');
  sr.textContent = '';
  setTimeout(() => { sr.textContent = text; }, 30);
}

/* ---------------------------------------------------------------- panel */

function openPanel(p) {
  state.panel = p;
  renderPanel();
  panelEl.hidden = false;
  panelEl.focus({ preventScroll: true });
}

function closePanel() {
  state.panel = null;
  state.impact = null;
  panelEl.hidden = true;
  clear(panelEl);
  if (state.sel) {
    state.sel = null;
    const h = hashFor();
    if (location.hash !== h) { suppressHash = true; location.hash = h; }
    applyHighlight();
    renderBreadcrumb();
  }
}

function panelHead(title, real, summary, badges) {
  const head = el('div', 'panel-head');
  const text = el('div', 'panel-head-text');
  text.appendChild(el('div', 'panel-title', title));
  if (real) text.appendChild(el('div', 'panel-real', real));
  if (summary) text.appendChild(el('div', 'panel-summary', summary));
  if (badges && badges.length) {
    const b = el('div', 'panel-badges');
    for (const x of badges) b.appendChild(x);
    text.appendChild(b);
  }
  head.appendChild(text);
  const close = el('button', 'panel-close');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close panel');
  const svg = svgEl('svg', { class: 'icon', viewBox: '0 0 16 16', width: '13', height: '13' });
  svg.appendChild(svgEl('path', { class: 'icon-stroke', d: 'M3.5 3.5 L12.5 12.5 M12.5 3.5 L3.5 12.5' }));
  close.appendChild(svg);
  close.addEventListener('click', closePanel);
  head.appendChild(close);
  return head;
}

function section(title) {
  const sec = el('div', 'panel-section');
  if (title) sec.appendChild(el('h3', null, title));
  return sec;
}

function linkButton(text, fn) {
  const b = el('button', 'linkish', text);
  b.type = 'button';
  b.addEventListener('click', fn);
  return b;
}

function smallButton(text, fn) {
  const b = el('button', 'btn small', text);
  b.type = 'button';
  b.addEventListener('click', (e) => fn(e));
  return b;
}

function renderPanel() {
  if (!state.panel) { panelEl.hidden = true; clear(panelEl); return; }
  panelEl.hidden = false;
  clear(panelEl);
  const p = state.panel;
  if (p.kind === 'table') renderTablePanel(byId.get(p.id));
  else if (p.kind === 'area') renderAreaPanel(areaById.get(p.id));
  else if (p.kind === 'health') renderHealthPanel();
  else if (p.kind === 'recent') renderRecentPanel();
  else if (p.kind === 'journeys') renderJourneysPanel();
  else if (p.kind === 'file') renderFilePanel(p.id);
}

function renderTablePanel(t) {
  if (!t) { closePanel(); return; }
  const badges = [];
  const area = areaOfTable.get(t.id);
  if (area && areaById.has(area)) badges.push(linkButton(areaById.get(area).name, () => openArea(area)));
  if (t.kind === 'view' || t.kind === 'materialized_view') badges.push(tag('View', 'plain'));
  if (t.external) badges.push(tag('External', 'plain'));
  if (t.recent) badges.push(tag(t.recent.change === 'new' ? 'New' : 'Changed', 'green'));
  panelEl.appendChild(panelHead(
    state.mode === 'developer' ? realName(t) : label(t),
    state.mode === 'developer' ? label(t) : realName(t),
    t.summary,
    badges
  ));
  const body = el('div', 'panel-body');

  const actions = section(null);
  const acts = el('div', 'panel-actions');
  const impactBtn = el('button', 'btn', 'What breaks if I change this?');
  impactBtn.type = 'button';
  impactBtn.setAttribute('data-testid', 'impact-button');
  impactBtn.addEventListener('click', () => {
    state.impact = state.impact === t.id ? null : t.id;
    applyHighlight();
    renderPanel();
  });
  acts.appendChild(impactBtn);
  actions.appendChild(acts);
  body.appendChild(actions);

  if (state.impact === t.id) body.appendChild(impactSection(t));

  const cols = section('What is in it');
  const list = el('div', 'col-list');
  const pk = new Set(t.primaryKey || []);
  for (const c of (t.columns || [])) {
    const row = el('div', 'col-row');
    row.setAttribute('data-col', c.name);
    const top = el('div', 'col-row-top');
    top.appendChild(el('span', 'col-desc', c.description || humanize(c.name)));
    top.appendChild(el('span', 'col-name', c.name));
    row.appendChild(top);
    const meta2 = el('div', 'col-meta');
    meta2.appendChild(el('span', 'col-type', c.type));
    const flags = [];
    if (pk.has(c.name) || c.primaryKey) flags.push('primary key');
    if (!c.nullable) flags.push('required');
    if (c.unique) flags.push('unique');
    if (c.generated) flags.push('generated');
    if (flags.length) meta2.appendChild(el('span', 'col-flags', flags.join(', ')));
    if (c.foreignKey && byId.has(c.foreignKey.table)) {
      const target = byId.get(c.foreignKey.table);
      meta2.appendChild(linkButton('→ ' + label(target), () => selectTable(target.id)));
    }
    row.appendChild(meta2);
    if (c.enum && enumById.has(c.enum)) {
      const e = enumById.get(c.enum);
      const ev = el('div', 'col-enum');
      ev.appendChild(document.createTextNode('Values: '));
      ev.appendChild(el('span', 'vals', (e.values || []).join(', ')));
      row.appendChild(ev);
    }
    list.appendChild(row);
  }
  cols.appendChild(list);
  body.appendChild(cols);

  const conn = section('Connected to');
  const sentences = el('div', 'sentence-list');
  let any = false;
  for (const r of (relsOut.get(t.id) || [])) {
    const to = byId.get(r.to);
    if (!to) continue;
    any = true;
    const s = el('div', 'sentence');
    if (r.kind === 'reads') {
      s.appendChild(document.createTextNode('This view reads '));
      s.appendChild(linkButton(label(to), () => selectTable(to.id)));
      s.appendChild(document.createTextNode('.'));
    } else {
      const verb = r.label || 'links to';
      s.appendChild(document.createTextNode('Each ' + low(singular(label(t))) + ' '));
      s.appendChild(document.createTextNode(r.optional ? 'can be ' : 'is '));
      s.appendChild(document.createTextNode(verb + ' one '));
      s.appendChild(linkButton(low(singular(label(to))), () => selectTable(to.id)));
      s.appendChild(document.createTextNode('.'));
    }
    sentences.appendChild(s);
  }
  for (const r of (relsIn.get(t.id) || [])) {
    const from = byId.get(r.from);
    if (!from) continue;
    any = true;
    const s = el('div', 'sentence');
    if (r.kind === 'reads') {
      s.appendChild(linkButton(label(from), () => selectTable(from.id)));
      s.appendChild(document.createTextNode(' reads this table.'));
    } else if (r.kind === 'one-to-one') {
      s.appendChild(document.createTextNode('One ' + low(singular(label(t))) + ' has one '));
      s.appendChild(linkButton(low(singular(label(from))), () => selectTable(from.id)));
      s.appendChild(document.createTextNode('.'));
    } else {
      s.appendChild(document.createTextNode('A ' + low(singular(label(t))) + ' can have many '));
      s.appendChild(linkButton(low(plural(label(from))), () => selectTable(from.id)));
      s.appendChild(document.createTextNode(r.optional ? ' (optional).' : '.'));
    }
    sentences.appendChild(s);
  }
  if (!any) sentences.appendChild(el('p', 'muted', 'Nothing points at this table and it points at nothing.'));
  conn.appendChild(sentences);
  body.appendChild(conn);

  if (meta.dialect === 'postgres' && ((t.rls && t.rls.enabled) || (t.policies || []).length)) {
    body.appendChild(accessSection(t));
  }

  if ((t.usedBy || []).length) {
    const used = section('Used by');
    for (const u of t.usedBy) {
      const row = el('div', 'usage-row');
      row.appendChild(el('span', 'usage-op', tag(u.op, u.op === 'delete' ? 'high' : u.op === 'write' ? 'medium' : 'plain')));
      const path = el('span', 'usage-path', u.file);
      path.title = u.file;
      row.appendChild(path);
      if (u.line) row.appendChild(el('span', 'usage-line', ':' + u.line));
      const cp = smallButton('Copy', () => copyText(u.file, cp));
      row.appendChild(cp);
      used.appendChild(row);
    }
    body.appendChild(used);
  }

  const myFindings = findingsByTable.get(t.id) || [];
  if (myFindings.length) {
    const iss = section('Issues');
    for (const f of myFindings) iss.appendChild(findingCard(f, true));
    body.appendChild(iss);
  }

  const tech = section('Technical details');
  const kv = (k, v, mono) => {
    const row = el('div', 'kv');
    row.appendChild(el('span', 'k', k));
    row.appendChild(el('span', 'v' + (mono ? ' mono' : ''), v));
    tech.appendChild(row);
  };
  if (t.file) kv('File', t.file + (t.line ? ':' + t.line : ''), true);
  if (t.stats && t.stats.rows != null) kv('Estimated rows', fmtRows(t.stats.rows) + (t.stats.bytes ? ' · ' + fmtRows(t.stats.bytes) + ' bytes' : ''));
  for (const ix of (t.indexes || [])) {
    const row = el('div', 'kv');
    row.appendChild(el('span', 'k', 'Index'));
    row.appendChild(el('span', 'v mono', (ix.name || '(unnamed)') + ' (' + (ix.columns || []).join(', ') + ')' + (ix.unique ? ' unique' : '')));
    tech.appendChild(row);
  }
  for (const c of (t.checks || [])) kv('Check', c.expression, true);
  for (const tr of (t.triggers || [])) kv('Trigger', tr.name + ' · ' + tr.timing + ' ' + (tr.events || []).join(', ') + ' → ' + tr.function, true);
  if (t.definition) {
    const row = el('div', 'kv');
    row.appendChild(el('span', 'k', 'Definition'));
    row.appendChild(el('div', 'policy-sql', t.definition));
    tech.appendChild(row);
  }
  if (tech.childNodes.length === 1) tech.appendChild(el('p', 'muted', 'Nothing extra recorded.'));
  body.appendChild(tech);

  panelEl.appendChild(body);
}

function impactSection(t) {
  const sec = section('What breaks if I change this');
  const tablesDep = new Set();
  const viewsDep = new Set();
  for (const r of (relsIn.get(t.id) || [])) {
    const from = byId.get(r.from);
    if (!from) continue;
    if (from.kind === 'view' || r.kind === 'reads') viewsDep.add(from.id);
    else tablesDep.add(from.id);
  }
  for (const tid of Array.from(tablesDep)) {
    for (const r of (relsIn.get(tid) || [])) {
      const from = byId.get(r.from);
      if (from && from.kind === 'view') viewsDep.add(from.id);
    }
  }
  const fns = functions_.filter(f => (f.tables || []).includes(t.id));
  const files = new Set();
  for (const u of (t.usedBy || [])) files.add(u.file);
  for (const tid of tablesDep) for (const u of (((byId.get(tid) || {}).usedBy) || [])) files.add(u.file);

  const list = (title, ids, kind) => {
    if (!ids.size) return;
    sec.appendChild(el('p', 'muted', title));
    const wrap = el('div', 'sentence-list');
    for (const id of ids) {
      const s = el('div', 'sentence');
      if (kind === 'file') {
        const path = el('span', 'usage-path', id);
        path.title = id;
        s.appendChild(path);
      } else {
        const x = byId.get(id);
        if (x) s.appendChild(linkButton(label(x), () => selectTable(id)));
      }
      wrap.appendChild(s);
    }
    sec.appendChild(wrap);
  };
  list('Tables that point at it:', tablesDep);
  list('Views that read it or its dependents:', viewsDep);
  if (fns.length) {
    sec.appendChild(el('p', 'muted', 'Functions that use it:'));
    const wrap = el('div', 'sentence-list');
    for (const f of fns) {
      const s = el('div', 'sentence');
      s.appendChild(el('span', null, f.name));
      wrap.appendChild(s);
    }
    sec.appendChild(wrap);
  }
  list('Code files that use it or its dependents:', files, 'file');
  if (!tablesDep.size && !viewsDep.size && !fns.length && !files.size) {
    sec.appendChild(el('p', 'muted', 'Nothing else depends on this table. Changing it should be safe.'));
  }
  return sec;
}

function accessSection(t) {
  const sec = section('Who can access');
  const rlsOn = t.rls && t.rls.enabled;
  sec.appendChild(el('p', null, rlsOn
    ? 'Row level security is on. These rules decide who can read and change rows through the API.'
    : 'Row level security is off. Anyone holding the public key can read and change every row.'));
  const roleWords = { anon: 'anyone', public: 'anyone', authenticated: 'signed-in customers', service_role: 'the server' };
  const cmdWords = { select: 'read', insert: 'add rows to', update: 'change rows in', delete: 'delete rows from', all: 'read and change rows in' };
  for (const p of (t.policies || [])) {
    const row = el('div', 'policy-row');
    const roles = (p.roles && p.roles.length ? p.roles : ['public']).map(r => roleWords[r] || r);
    const roleText = cap(roles.join(' and '));
    const cmd = cmdWords[p.command] || p.command;
    const cond = p.using || p.check;
    const open = !cond || cond.trim() === 'true';
    const text = el('div', 'policy-text');
    text.appendChild(document.createTextNode(roleText + ' can ' + cmd + ' ' + (open ? 'every row in ' : 'rows in ') + low(label(t)) + (open ? '.' : ' that match a rule.')));
    row.appendChild(text);
    const pre = el('div', 'policy-sql', cond || 'true');
    pre.hidden = true;
    row.appendChild(pre);
    const toggle = smallButton('Show rule', () => {
      pre.hidden = !pre.hidden;
      toggle.textContent = pre.hidden ? 'Show rule' : 'Hide rule';
    });
    row.appendChild(toggle);
    sec.appendChild(row);
  }
  if (!(t.policies || []).length) {
    sec.appendChild(el('p', 'muted', rlsOn ? 'No policies: nobody can read this table through the API. Only the server can.' : 'No policies are defined.'));
  }
  return sec;
}

function findingCard(f, inTable) {
  const card = el('div', 'finding ' + f.severity);
  const title = el('div', 'finding-title');
  title.appendChild(tag(f.severity, f.severity === 'high' ? 'high' : f.severity === 'medium' ? 'medium' : 'low'));
  title.appendChild(el('span', null, f.title));
  card.appendChild(title);
  if (f.detail) card.appendChild(el('div', 'finding-detail', f.detail));
  const acts = el('div', 'finding-actions');
  if (f.table && byId.has(f.table) && !inTable) {
    acts.appendChild(smallButton('Show on map', () => selectTable(f.table)));
  }
  if (f.fix) {
    const cp = smallButton('Copy fix request', () => copyText(f.fix, cp));
    acts.appendChild(cp);
  }
  const dismissed = state.dismissed.has(f.id);
  acts.appendChild(smallButton(dismissed ? 'Restore' : 'Not a problem', () => {
    if (dismissed) state.dismissed.delete(f.id); else state.dismissed.add(f.id);
    store.set('dbplan.dismissed', JSON.stringify(Array.from(state.dismissed)));
    renderPanel();
    renderHealthCount();
    renderCanvas();
  }));
  card.appendChild(acts);
  return card;
}

function renderAreaPanel(a) {
  if (!a) { closePanel(); return; }
  const ts = (a.tables || []).map(id => byId.get(id)).filter(Boolean);
  panelEl.appendChild(panelHead(a.name, null, a.summary, [tag(ts.length + (ts.length === 1 ? ' table' : ' tables'), 'plain')]));
  const body = el('div', 'panel-body');
  const acts = section(null);
  const row = el('div', 'panel-actions');
  row.appendChild(smallButton('Open area on the map', () => openArea(a.id)));
  acts.appendChild(row);
  body.appendChild(acts);
  const sec = section('Tables in this area');
  const list = el('div', 'sentence-list');
  for (const t of ts) {
    const s = el('div', 'sentence');
    s.appendChild(linkButton(label(t), () => selectTable(t.id)));
    if (t.summary) s.appendChild(el('span', 'muted', ' · ' + t.summary));
    list.appendChild(s);
  }
  sec.appendChild(list);
  body.appendChild(sec);
  panelEl.appendChild(body);
}

function renderHealthPanel() {
  const active = findings.filter(f => !state.dismissed.has(f.id));
  const dismissed = findings.filter(f => state.dismissed.has(f.id));
  panelEl.appendChild(panelHead('Health', null,
    active.length ? active.length + (active.length === 1 ? ' finding' : ' findings') + ' on this map.' : 'No problems found.',
    null));
  const body = el('div', 'panel-body');

  if (!findings.length) {
    const sec = section(null);
    sec.appendChild(el('p', null, 'No problems were found.'));
    if (checks.length) {
      sec.appendChild(el('p', 'muted', 'What was checked:'));
      const list = el('div', 'sentence-list');
      for (const c of checks) {
        const s = el('div', 'sentence');
        s.appendChild(document.createTextNode(c.name + (c.ran === false && c.note ? ' (' + c.note + ')' : '')));
        list.appendChild(s);
      }
      sec.appendChild(list);
    }
    body.appendChild(sec);
  } else {
    for (const sev of ['high', 'medium', 'low']) {
      const group = active.filter(f => f.severity === sev);
      if (!group.length) continue;
      const sec = section(sev === 'high' ? 'High' : sev === 'medium' ? 'Medium' : 'Low');
      for (const f of group) sec.appendChild(findingCard(f, false));
      body.appendChild(sec);
    }
    if (dismissed.length) {
      const sec = section('Not a problem (' + dismissed.length + ')');
      for (const f of dismissed) sec.appendChild(findingCard(f, false));
      body.appendChild(sec);
    }
  }

  if (checks.length) {
    const sec = section('Checks that ran');
    for (const c of checks) {
      const row = el('div', 'check-row');
      row.appendChild(el('span', 'check-name', c.name));
      let cls = 'ok';
      let text = 'OK';
      if (c.ran === false) { cls = ''; text = c.note || 'did not run'; }
      else if (c.found > 0) {
        cls = findings.some(f => f.check === c.id && f.severity === 'high') ? 'bad' : 'warn';
        text = c.found + (c.found === 1 ? ' finding' : ' findings');
      }
      row.appendChild(el('span', 'check-result ' + cls, text));
      sec.appendChild(row);
    }
    body.appendChild(sec);
  }

  if (drifts.length) {
    const sec = section('Differences with the real database');
    for (const d of drifts) {
      const card = el('div', 'finding medium');
      card.appendChild(el('div', 'finding-title', d.title));
      if (d.detail) card.appendChild(el('div', 'finding-detail', d.detail));
      if (d.table && byId.has(d.table)) {
        const acts = el('div', 'finding-actions');
        acts.appendChild(smallButton('Show on map', () => selectTable(d.table)));
        card.appendChild(acts);
      }
      sec.appendChild(card);
    }
    body.appendChild(sec);
  }
  panelEl.appendChild(body);
}

function renderRecentPanel() {
  const tasks = (plan.recent && plan.recent.tasks) || [];
  panelEl.appendChild(panelHead('Recent work', null,
    tasks.length ? tasks.length + (tasks.length === 1 ? ' task' : ' tasks') + ' since the last map.' : 'No recent work.',
    null));
  const body = el('div', 'panel-body');
  if (!tasks.length) {
    body.appendChild(el('p', 'muted', 'Nothing has changed since this map was built.'));
    panelEl.appendChild(body);
    return;
  }
  for (const task of tasks) {
    const sec = el('div', 'task');
    sec.appendChild(el('div', 'task-title', task.title));
    if (task.request) sec.appendChild(el('div', 'task-request', 'Asked: ' + task.request));
    if (task.summary) sec.appendChild(el('div', 'task-summary', task.summary));
    const items = el('div', 'task-items');
    for (const it of (task.items || [])) {
      const t = byId.get(it.table);
      if (!t) continue;
      const row = el('div', 'task-item');
      row.appendChild(linkButton(label(t), () => selectTable(it.table)));
      row.appendChild(tag(it.change === 'new' ? 'New' : 'Changed', 'green'));
      if (it.note) row.appendChild(el('span', 'note', it.note));
      items.appendChild(row);
    }
    sec.appendChild(items);
    body.appendChild(sec);
  }
  const acts = section(null);
  const row = el('div', 'panel-actions');
  row.appendChild(smallButton('Show changed tables on the map', openRecent));
  acts.appendChild(row);
  body.appendChild(acts);
  panelEl.appendChild(body);
}

function renderJourneysPanel() {
  panelEl.appendChild(panelHead('Journeys', null, 'Follow one story through the map, step by step.', null));
  const body = el('div', 'panel-body');
  if (!journeys.length) {
    body.appendChild(el('p', 'muted', 'No journeys were written for this map.'));
    panelEl.appendChild(body);
    return;
  }
  const sec = section(null);
  for (const j of journeys) {
    const row = el('div', 'journey-row');
    const text = el('div', 'journey-text');
    text.appendChild(el('div', 'journey-name', j.name));
    if (j.summary) text.appendChild(el('div', 'journey-summary', j.summary));
    text.appendChild(el('div', 'journey-summary', (j.steps || []).length + ' steps'));
    row.appendChild(text);
    row.appendChild(smallButton('Play', () => startPlayer('journey', j.name, j.steps || [])));
    sec.appendChild(row);
  }
  body.appendChild(sec);
  panelEl.appendChild(body);
}

function renderFilePanel(file) {
  panelEl.appendChild(panelHead(file, null, 'Tables this file reads or writes.', null));
  const body = el('div', 'panel-body');
  const sec = section('Tables');
  const list = el('div', 'sentence-list');
  let any = false;
  for (const t of tables) {
    const uses = (t.usedBy || []).filter(u => u.file === file);
    if (!uses.length) continue;
    any = true;
    const s = el('div', 'sentence');
    s.appendChild(linkButton(label(t), () => selectTable(t.id)));
    s.appendChild(el('span', 'muted', ' · ' + uses.map(u => u.op).join(', ')));
    list.appendChild(s);
  }
  if (!any) list.appendChild(el('p', 'muted', 'No tables recorded for this file.'));
  sec.appendChild(list);
  body.appendChild(sec);
  panelEl.appendChild(body);
}

/* ---------------------------------------------------------------- chrome: top bar, breadcrumb, view switch */

function renderHealthCount() {
  const count = $('#health-count');
  const active = findings.filter(f => !state.dismissed.has(f.id));
  const high = active.filter(f => f.severity === 'high').length;
  const med = active.filter(f => f.severity === 'medium').length;
  const n = high + med;
  if (!n) { count.hidden = true; return; }
  count.hidden = false;
  count.textContent = String(n);
  count.className = 'count' + (high ? ' has-high' : '');
}

function renderChrome() {
  $('#project-name').textContent = meta.project || 'Database';
  document.title = (meta.project ? meta.project + ' · ' : '') + 'dbplan';
  renderHealthCount();
  $('#btn-recent').hidden = !((plan.recent && plan.recent.tasks || []).length);
  $('#btn-tour').hidden = !tour.length;
  $('#btn-journeys').hidden = !journeys.length;
  renderViewSwitch();
  renderBreadcrumb();
}

function renderViewSwitch() {
  const vs = $('#view-switch');
  clear(vs);
  const btn = (kind, text, fn) => {
    const b = el('button', null, text);
    b.type = 'button';
    b.setAttribute('aria-pressed', state.view.kind === kind ? 'true' : 'false');
    b.addEventListener('click', fn);
    return b;
  };
  if (areas.length > 1) vs.appendChild(btn('overview', 'Areas', openOverview));
  if (state.view.kind === 'area' && areaById.has(state.view.area)) {
    vs.appendChild(btn('area', areaById.get(state.view.area).name, () => {}));
  }
  vs.appendChild(btn('all', 'All tables', openAll));
  if (state.view.kind === 'recent') vs.appendChild(btn('recent', 'Recent work', openRecent));
  vs.hidden = !vs.childNodes.length;
}

function renderBreadcrumb() {
  const bc = $('#breadcrumb');
  clear(bc);
  const crumb = (text, fn, current) => {
    const b = el('button', 'crumb' + (current ? ' current' : ''), text);
    b.type = 'button';
    if (current) b.setAttribute('aria-current', 'page');
    else if (fn) b.addEventListener('click', fn);
    return b;
  };
  const sep = () => el('span', 'sep', '›');
  const v = state.view;
  if (v.kind === 'overview') {
    bc.appendChild(crumb('All areas', null, true));
  } else if (v.kind === 'area') {
    bc.appendChild(crumb('All areas', openOverview));
    bc.appendChild(sep());
    const a = areaById.get(v.area);
    bc.appendChild(crumb(a ? a.name : 'Area', null, !state.sel));
    if (state.sel && byId.has(state.sel)) {
      bc.appendChild(sep());
      bc.appendChild(crumb(label(byId.get(state.sel)), null, true));
    }
  } else if (v.kind === 'all') {
    if (areas.length > 1) bc.appendChild(crumb('All areas', openOverview));
    else bc.appendChild(el('span', 'crumb current', 'All areas'));
    bc.appendChild(sep());
    bc.appendChild(crumb('All tables', null, !state.sel));
    if (state.sel && byId.has(state.sel)) {
      bc.appendChild(sep());
      bc.appendChild(crumb(label(byId.get(state.sel)), null, true));
    }
  } else if (v.kind === 'recent') {
    bc.appendChild(crumb('All areas', openOverview));
    bc.appendChild(sep());
    bc.appendChild(crumb('Recent work', null, true));
  }
}

/* ---------------------------------------------------------------- search */

function openSearch() {
  const overlay = $('#search-overlay');
  overlay.hidden = false;
  const input = $('#search-input');
  input.value = '';
  renderSearchResults('');
  input.focus();
}
function closeSearch() {
  $('#search-overlay').hidden = true;
  $('#search-input').value = '';
  canvas.focus({ preventScroll: true });
}

function rank(text, q) {
  const t = String(text || '').toLowerCase();
  if (t === q) return 0;
  if (t.startsWith(q)) return 1;
  if (t.includes(' ' + q)) return 2;
  if (t.includes(q)) return 3;
  return -1;
}

function searchAll(q) {
  q = q.trim().toLowerCase();
  if (!q) return [];
  const items = [];
  for (const t of tables) {
    const r = Math.min(rank(label(t), q), rank(realName(t), q));
    if (r >= 0) items.push({ kind: 'table', id: t.id, main: label(t), sub: realName(t), score: r });
  }
  for (const a of areas) {
    const r = rank(a.name, q);
    if (r >= 0) items.push({ kind: 'area', id: a.id, main: a.name, sub: (a.tables || []).length + ' tables', score: r + 0.5 });
  }
  for (const t of tables) {
    for (const c of (t.columns || [])) {
      const r = Math.min(rank(c.description || '', q), rank(c.name, q));
      if (r >= 0) items.push({ kind: 'column', id: t.id, col: c.name, main: c.description || humanize(c.name), sub: label(t) + ' · ' + c.name, score: r + 1 });
    }
  }
  const files = new Map();
  for (const t of tables) for (const u of (t.usedBy || [])) {
    if (!files.has(u.file)) files.set(u.file, new Set());
    files.get(u.file).add(t.id);
  }
  for (const [f, ts] of files) {
    const r = rank(f, q);
    if (r >= 0) items.push({ kind: 'file', id: f, main: f, sub: ts.size + (ts.size === 1 ? ' table' : ' tables'), score: r + 1.5 });
  }
  const order = { table: 0, area: 1, column: 2, file: 3 };
  items.sort((a, b) => (a.score - b.score) || (order[a.kind] - order[b.kind]) || a.main.localeCompare(b.main));
  return items.slice(0, 40);
}

function renderSearchResults(q) {
  const box = $('#search-results');
  clear(box);
  state.search.items = searchAll(q);
  state.search.active = 0;
  if (!q.trim()) {
    box.appendChild(el('div', 'search-empty', 'Type to search tables, columns, areas and files.'));
    return;
  }
  if (!state.search.items.length) {
    box.appendChild(el('div', 'search-empty', 'Nothing found for "' + q + '".'));
    return;
  }
  const groups = { table: 'Tables', area: 'Areas', column: 'Columns', file: 'Files' };
  let lastKind = null;
  state.search.items.forEach((item, i) => {
    if (item.kind !== lastKind) {
      box.appendChild(el('div', 'search-group', groups[item.kind]));
      lastKind = item.kind;
    }
    const row = el('button', 'search-row' + (i === 0 ? ' active' : ''));
    row.type = 'button';
    row.setAttribute('role', 'option');
    row.setAttribute('data-index', String(i));
    row.appendChild(el('span', 'r-main', item.main));
    row.appendChild(el('span', 'r-sub', item.sub));
    row.addEventListener('click', () => activateSearch(i));
    row.addEventListener('mousemove', () => setActiveSearch(i));
    box.appendChild(row);
  });
}

function setActiveSearch(i) {
  state.search.active = i;
  for (const row of document.querySelectorAll('#search-results .search-row')) {
    row.classList.toggle('active', Number(row.getAttribute('data-index')) === i);
  }
  const active = $('#search-results .search-row.active');
  if (active) active.scrollIntoView({ block: 'nearest' });
}

function activateSearch(i) {
  const item = state.search.items[i];
  if (!item) return;
  closeSearch();
  if (item.kind === 'table') selectTable(item.id);
  else if (item.kind === 'area') openArea(item.id);
  else if (item.kind === 'file') openPanel({ kind: 'file', id: item.id });
  else if (item.kind === 'column') {
    selectTable(item.id);
    setTimeout(() => {
      let row = null;
      for (const r of panelEl.querySelectorAll('.col-row')) {
        if (r.getAttribute('data-col') === item.col) { row = r; break; }
      }
      if (row) {
        row.classList.add('flash');
        row.scrollIntoView({ block: 'center' });
        setTimeout(() => row.classList.remove('flash'), 2000);
      }
    }, 80);
  }
}

$('#search-input').addEventListener('input', (e) => renderSearchResults(e.target.value));
$('#search-input').addEventListener('keydown', (e) => {
  const n = state.search.items.length;
  if (e.key === 'ArrowDown') { e.preventDefault(); if (n) setActiveSearch((state.search.active + 1) % n); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); if (n) setActiveSearch((state.search.active - 1 + n) % n); }
  else if (e.key === 'Enter') { e.preventDefault(); activateSearch(state.search.active); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSearch(); }
});
$('#search-overlay').addEventListener('click', (e) => { if (e.target === $('#search-overlay')) closeSearch(); });

/* ---------------------------------------------------------------- player */

function startPlayer(kind, title, steps) {
  if (!steps || !steps.length) return;
  state.player = { kind, title, steps, i: 0 };
  renderPlayer();
  gotoStep(0);
}

function closePlayer() {
  state.player = null;
  state.callouts = state.callouts.filter(c => c.kind !== 'player');
  renderPlayer();
  renderCallouts();
}

async function gotoStep(i) {
  const p = state.player;
  if (!p) return;
  p.i = clamp(i, 0, p.steps.length - 1);
  const step = p.steps[p.i];
  if (!step || !byId.has(step.table)) { renderPlayer(); return; }
  // the player shows the table in its own room, not as a ghost on the side
  const area = areaOfTable.get(step.table);
  const inOwnArea = state.view.kind === 'area' && state.view.area === area;
  const inAll = state.view.kind === 'all';
  if (!inOwnArea && !inAll) {
    state.view = area ? { kind: 'area', area } : { kind: 'all', area: null };
    state.autoFit = false;
    const h = hashFor();
    if (location.hash !== h) { suppressHash = true; location.hash = h; }
    renderChrome();
    await renderCanvas();
  }
  state.callouts = state.callouts.filter(c => c.kind !== 'player');
  state.callouts.push({ kind: 'player', table: step.table, title: step.title, note: step.note, action: step.action });
  renderCallouts();
  centerOnTable(step.table);
  renderPlayer();
  announce('Step ' + (p.i + 1) + ' of ' + p.steps.length + ': ' + (step.title || ''));
}

function renderPlayer() {
  const bar = $('#player');
  const p = state.player;
  if (!p) { bar.hidden = true; return; }
  bar.hidden = false;
  const step = p.steps[p.i] || {};
  $('#player-title').textContent = p.title + (step.title ? ' · ' + step.title : '');
  $('#player-note').textContent = step.note || '';
  $('#player-status').textContent = 'Step ' + (p.i + 1) + ' of ' + p.steps.length;
  $('#player-prev').disabled = p.i === 0;
  $('#player-next').disabled = p.i >= p.steps.length - 1;
}

$('#player-prev').addEventListener('click', () => { if (state.player) gotoStep(state.player.i - 1); });
$('#player-next').addEventListener('click', () => { if (state.player) gotoStep(state.player.i + 1); });
$('#player-close').addEventListener('click', closePlayer);

function startTour() {
  store.set('dbplan.tourOffered', '1');
  hideToast();
  startPlayer('tour', 'Start here', tour);
}

/* ---------------------------------------------------------------- toast */

let toastTimer = null;
function showToast(text, actions) {
  const toast = $('#toast');
  clear(toast);
  toast.appendChild(el('span', 'toast-text', text));
  for (const a of actions || []) {
    const b = el('button', 'btn small', a.label);
    b.type = 'button';
    b.addEventListener('click', a.fn);
    toast.appendChild(b);
  }
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 15000);
}
function hideToast() {
  $('#toast').hidden = true;
  clearTimeout(toastTimer);
}

/* ---------------------------------------------------------------- ask */

function renderAskBar() {
  const bar = $('#ask-bar');
  if (exported) { bar.hidden = true; return; }
  bar.hidden = false;
  $('#ask-stop').hidden = !state.ask.busy;
  $('#ask-send').hidden = state.ask.busy;
  $('#ask-input').disabled = state.ask.busy;
}

function showAskPanel() {
  askPanelEl.hidden = false;
}

function closeAskPanel() {
  askPanelEl.hidden = true;
  clear(askPanelEl);
}

function askUnavailable(q) {
  showAskPanel();
  clear(askPanelEl);
  askPanelEl.appendChild(panelHead('Ask', null, null, null));
  const body = el('div', 'panel-body');
  body.appendChild(el('p', null, 'Asking needs the local server. Run node dbplan/serve.mjs in the project folder, then open the address it prints.'));
  if (q) {
    const acts = el('div', 'panel-actions');
    const cp = smallButton('Copy question', () => copyText(q, cp));
    acts.appendChild(cp);
    body.appendChild(acts);
  }
  askPanelEl.appendChild(body);
  askPanelEl.focus({ preventScroll: true });
}

function askError(message) {
  showAskPanel();
  clear(askPanelEl);
  askPanelEl.appendChild(panelHead('Ask', null, null, null));
  const body = el('div', 'panel-body');
  body.appendChild(el('p', null, message));
  askPanelEl.appendChild(body);
}

async function askSubmit() {
  const input = $('#ask-input');
  const q = input.value.trim();
  if (!q || state.ask.busy) return;
  if (!state.ask.available) { askUnavailable(q); return; }
  state.ask.busy = true;
  state.ask.lastQuestion = q;
  renderAskBar();
  const progress = $('#ask-progress');
  progress.hidden = false;
  progress.textContent = 'Thinking...';
  const ctrl = new AbortController();
  state.ask.ctrl = ctrl;
  try {
    const res = await fetch('/api/ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dbplan-token': token },
      body: JSON.stringify({ question: q, history: state.ask.history }),
      signal: ctrl.signal,
    });
    if (!res.ok || !res.body) throw new Error('bad response');
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      buf += dec.decode(part.value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const raw = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        handleAskEvent(raw);
      }
    }
  } catch (e) {
    if (e && e.name === 'AbortError') {
      progress.textContent = 'Stopped.';
      setTimeout(() => { progress.hidden = true; }, 1500);
    } else {
      askError('The question could not be sent. Is the local server still running?');
    }
  } finally {
    state.ask.busy = false;
    state.ask.ctrl = null;
    renderAskBar();
    setTimeout(() => { $('#ask-progress').hidden = true; }, 400);
  }
}

function handleAskEvent(raw) {
  let event = 'message';
  let data = '';
  for (const line of raw.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data += line.slice(5).trim();
  }
  let obj = null;
  try { obj = JSON.parse(data); } catch (e) { return; }
  if (event === 'progress') {
    const progress = $('#ask-progress');
    progress.hidden = false;
    progress.textContent = obj.text || 'Working...';
  } else if (event === 'answer') {
    showAnswer(obj);
  } else if (event === 'error') {
    askError(obj.message || 'Something went wrong while answering.');
  }
}

function showAnswer(obj) {
  const q = state.ask.lastQuestion;
  state.ask.history.push({ question: q, answer: obj.answer || '' });
  if (state.ask.history.length > 12) state.ask.history.shift();
  showAskPanel();
  clear(askPanelEl);
  askPanelEl.appendChild(panelHead('Answer', null, null, null));
  const body = el('div', 'panel-body');
  if (q) body.appendChild(el('div', 'ask-question', q));
  const md = el('div', 'md');
  renderMarkdown(obj.answer || '', md);
  body.appendChild(md);
  body.appendChild(el('div', 'ask-meta', 'Ask a follow-up below. The conversation stays in this tab.'));
  askPanelEl.appendChild(body);
  askPanelEl.focus({ preventScroll: true });

  const mentioned = (obj.tables || []).filter(t => byId.has(t.id));
  state.ask.tables = mentioned;
  state.callouts = state.callouts.filter(c => c.kind !== 'ask');
  if (mentioned.length) {
    const areaIds = new Set(mentioned.map(t => areaOfTable.get(t.id)).filter(Boolean));
    if (areaIds.size === 1 && areas.length > 1) state.view = { kind: 'area', area: Array.from(areaIds)[0] };
    else state.view = { kind: 'all', area: null };
    state.sel = null;
    state.autoFit = true;
    const h = hashFor();
    if (location.hash !== h) { suppressHash = true; location.hash = h; }
    for (const t of mentioned.slice(0, 4)) {
      if (t.note) state.callouts.push({ kind: 'ask', table: t.id, title: label(byId.get(t.id)), note: t.note });
    }
    renderChrome();
    renderCanvas();
  } else {
    applyHighlight();
  }
  const steps = (obj.steps || []).filter(s => byId.has(s.table));
  if (steps.length) startPlayer('ask', 'From your question', steps);
}

$('#ask-form').addEventListener('submit', (e) => { e.preventDefault(); askSubmit(); });
$('#ask-stop').addEventListener('click', () => { if (state.ask.ctrl) state.ask.ctrl.abort(); });

/* small markdown renderer: builds DOM nodes, never innerHTML with data */
function renderMarkdown(text, container) {
  clear(container);
  const lines = String(text).split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      const buf = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) { buf.push(lines[i]); i++; }
      i++;
      const pre = el('pre');
      pre.appendChild(el('code', null, buf.join('\n')));
      container.appendChild(pre);
      continue;
    }
    if (/^\s*$/.test(line)) { i++; continue; }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      const heading = el('h' + Math.min(h[1].length + 1, 4));
      renderInline(heading, h[2]);
      container.appendChild(heading);
      i++;
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const ul = el('ul');
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        const li = el('li');
        renderInline(li, lines[i].replace(/^\s*[-*]\s+/, ''));
        ul.appendChild(li);
        i++;
      }
      container.appendChild(ul);
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const ol = el('ol');
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const li = el('li');
        renderInline(li, lines[i].replace(/^\s*\d+\.\s+/, ''));
        ol.appendChild(li);
        i++;
      }
      container.appendChild(ol);
      continue;
    }
    if (/^>\s?/.test(line)) {
      const bq = el('blockquote');
      renderInline(bq, line.replace(/^>\s?/, ''));
      container.appendChild(bq);
      i++;
      continue;
    }
    const p = el('p');
    renderInline(p, line);
    container.appendChild(p);
    i++;
  }
}

function renderInline(parent, text) {
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\[[^\]\n]+\]\([^)\n]+\))/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
    const tok = m[0];
    if (tok.charAt(0) === '`') {
      parent.appendChild(el('code', null, tok.slice(1, -1)));
    } else if (tok.startsWith('**')) {
      parent.appendChild(el('strong', null, tok.slice(2, -2)));
    } else if (tok.charAt(0) === '*') {
      parent.appendChild(el('em', null, tok.slice(1, -1)));
    } else {
      const mm = tok.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (mm) {
        const a = el('a', null, mm[1]);
        if (/^https?:\/\//i.test(mm[2]) || /^mailto:/i.test(mm[2])) {
          a.href = mm[2];
          a.target = '_blank';
          a.rel = 'noopener';
        }
        parent.appendChild(a);
      }
    }
    last = m.index + tok.length;
  }
  if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
}

/* ---------------------------------------------------------------- export */

function openExport() {
  $('#export-dialog').hidden = false;
  $('#export-go').focus();
}
function closeExport() {
  $('#export-dialog').hidden = true;
}

function buildExport() {
  const includeRecent = $('#export-recent').checked;
  const includeHealth = $('#export-health').checked;
  const p = JSON.parse(JSON.stringify(plan));
  delete p.meta.root;
  p.meta.exported = true;
  if (!includeRecent) {
    p.recent = { tasks: [] };
    p.changes = [];
    for (const t of p.tables) t.recent = null;
  }
  if (!includeHealth) {
    p.health = [];
    p.checks = [];
    p.drift = [];
    for (const t of p.tables) t.health = [];
  }
  for (const t of p.tables) t.usedBy = [];
  p.warnings = [];

  const clone = document.documentElement.cloneNode(true);
  const tokenMeta2 = clone.querySelector('meta[name="dbplan-token"]');
  if (tokenMeta2) tokenMeta2.remove();
  for (const sel of ['#layer', '#panel', '#ask-panel', '#breadcrumb', '#player', '#toast',
    '#search-overlay', '#export-dialog', '#help-dialog', '#menu-pop', '#canvas-empty',
    '#view-switch', '#ask-progress', '#sr-status', '#health-count', '#project-name']) {
    const node = clone.querySelector(sel);
    if (node) clear(node);
  }
  for (const node of Array.from(clone.querySelectorAll('[style]'))) node.removeAttribute('style');
  clone.removeAttribute('data-ready');
  const planEl = clone.querySelector('#plan');
  if (planEl) planEl.textContent = JSON.stringify(p).replace(/</g, '\\u003c');
  const askBar = clone.querySelector('#ask-bar');
  if (askBar) askBar.remove();
  return '<!DOCTYPE html>\n' + clone.outerHTML;
}

$('#export-go').addEventListener('click', () => {
  const html = buildExport();
  const blob = new Blob([html], { type: 'text/html' });
  const url = URL.createObjectURL(blob);
  const a = el('a');
  a.href = url;
  const slug = String(meta.project || 'database').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  a.download = 'dbplan-' + (slug || 'map') + '.html';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  closeExport();
});
$('#export-cancel').addEventListener('click', closeExport);
$('#export-health').addEventListener('change', (e) => {
  $('#export-health-warn').hidden = !e.target.checked;
});
$('#export-dialog').addEventListener('click', (e) => { if (e.target === $('#export-dialog')) closeExport(); });

/* ---------------------------------------------------------------- help */

function renderHelp() {
  const body = $('#help-body');
  clear(body);
  body.appendChild(el('p', null, (meta.project || 'This project') + ': ' + tables.length + ' tables'
    + (areas.length ? ' in ' + areas.length + ' areas' : '')
    + (meta.dialect ? ', ' + meta.dialect : '') + '.'));
  if (meta.builtAt) {
    const d = new Date(meta.builtAt);
    if (!isNaN(d)) body.appendChild(el('p', null, 'Map built ' + d.toLocaleString() + '.'));
  }
  body.appendChild(el('p', null, 'Everything on this page comes from one file. Nothing is sent anywhere unless you ask a question through the local server.'));
  const h = el('p', null, 'Keys');
  h.style.fontWeight = '600';
  body.appendChild(h);
  const list = el('div', 'sentence-list');
  const keys = [
    ['/', 'Search (or Control K)'],
    ['0', 'Fit the map to the screen'],
    ['+ and -', 'Zoom in and out'],
    ['Arrow keys', 'Move through a tour or journey'],
    ['Escape', 'Close the top most panel or dialog'],
    ['Enter on a card', 'Open its details'],
    ['Drag', 'Pan the map. Control + wheel or pinch zooms'],
  ];
  for (const pair of keys) {
    const row = el('div', 'sentence');
    row.appendChild(el('kbd', 'kbd', pair[0]));
    row.appendChild(document.createTextNode(' ' + pair[1]));
    list.appendChild(row);
  }
  body.appendChild(list);
}

function openHelp() {
  $('#help-dialog').hidden = false;
  $('#help-close').focus();
}
function closeHelp() {
  $('#help-dialog').hidden = true;
}

/* ---------------------------------------------------------------- menu (narrow screens) */

function buildMenu() {
  const menu = $('#menu-pop');
  clear(menu);
  const item = (label2, fn) => {
    const b = el('button', 'tbtn', label2);
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.addEventListener('click', () => { toggleMenu(false); fn(); });
    return b;
  };
  menu.appendChild(item('Search', openSearch));
  if (tour.length) menu.appendChild(item('Start here', startTour));
  if (journeys.length) menu.appendChild(item('Journeys', () => openPanel({ kind: 'journeys' })));
  menu.appendChild(item('Health', () => openPanel({ kind: 'health' })));
  if (((plan.recent && plan.recent.tasks) || []).length) menu.appendChild(item('Recent work', openRecent));
  menu.appendChild(el('div', 'menu-sep'));
  const seg = el('div', 'segmented');
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', 'Detail level');
  for (const m of ['simple', 'developer']) {
    const b = el('button', null, cap(m));
    b.type = 'button';
    b.setAttribute('data-mode', m);
    b.setAttribute('aria-pressed', state.mode === m ? 'true' : 'false');
    b.addEventListener('click', () => { setMode(m); renderCanvas(); });
    seg.appendChild(b);
  }
  menu.appendChild(seg);
  menu.appendChild(item('Export', openExport));
  menu.appendChild(item('Switch theme', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark')));
  menu.appendChild(item('Help', openHelp));
}

function toggleMenu(force) {
  const menu = $('#menu-pop');
  const btn = $('#btn-menu');
  const open = force != null ? force : menu.hidden;
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

/* ---------------------------------------------------------------- global events */

function closeTopMost() {
  if (!$('#export-dialog').hidden) { closeExport(); return; }
  if (!$('#help-dialog').hidden) { closeHelp(); return; }
  if (!$('#search-overlay').hidden) { closeSearch(); return; }
  if (!$('#menu-pop').hidden) { toggleMenu(false); return; }
  if (state.player) { closePlayer(); return; }
  if (!askPanelEl.hidden) { closeAskPanel(); return; }
  if (state.panel) { closePanel(); return; }
  if (state.sel) {
    state.sel = null;
    const h = hashFor();
    if (location.hash !== h) { suppressHash = true; location.hash = h; }
    applyHighlight();
    renderBreadcrumb();
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closeTopMost(); return; }
  const ae = document.activeElement;
  const typing = ae && (/^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) || ae.isContentEditable);
  if (typing) return;
  if (e.key === '/' || ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K'))) {
    e.preventDefault();
    openSearch();
    return;
  }
  if (state.player && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
    e.preventDefault();
    gotoStep(state.player.i + (e.key === 'ArrowRight' ? 1 : -1));
    return;
  }
  if (e.key === '0') { state.autoFit = true; fitView(true); return; }
  if (e.key === '+' || e.key === '=') { state.autoFit = false; zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1.25, true); return; }
  if (e.key === '-' || e.key === '_') { state.autoFit = false; zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 0.8, true); return; }
});

$('#btn-search').addEventListener('click', openSearch);
$('#btn-tour').addEventListener('click', startTour);
$('#btn-journeys').addEventListener('click', () => openPanel({ kind: 'journeys' }));
$('#btn-health').addEventListener('click', () => openPanel({ kind: 'health' }));
$('#btn-recent').addEventListener('click', openRecent);
$('#btn-export').addEventListener('click', openExport);
$('#btn-theme').addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
$('#btn-help').addEventListener('click', openHelp);
$('#btn-menu').addEventListener('click', () => toggleMenu());
$('#help-close').addEventListener('click', closeHelp);
$('#help-dialog').addEventListener('click', (e) => { if (e.target === $('#help-dialog')) closeHelp(); });
for (const b of document.querySelectorAll('#mode-switch button')) {
  b.addEventListener('click', () => { setMode(b.getAttribute('data-mode')); renderCanvas(); });
}

/* ---------------------------------------------------------------- boot */

function renderAll() {
  renderChrome();
  renderPanel();
  renderPlayer();
  renderCanvas();
}

function boot() {
  setTheme(initialTheme(), false);
  setMode(state.mode, false);
  buildMenu();
  renderHelp();
  renderAskBar();
  const start = () => {
    if (!location.hash) {
      try { history.replaceState(null, '', hashFor()); } catch (e) { location.hash = hashFor(); }
    }
    applyHash();
    if (!ready) renderAll();
  };
  // Measure cards only once the real fonts are in, otherwise every height is wrong.
  if (document.fonts && document.fonts.ready) {
    let started = false;
    const once = () => { if (!started) { started = true; start(); } };
    document.fonts.ready.then(once, once);
    setTimeout(once, 1500);
  } else {
    start();
  }

  if (served && !exported) {
    fetch('/api/status', { headers: { 'x-dbplan-token': token } })
      .then(r => (r.ok ? r.json() : null))
      .then(s => {
        state.ask.available = !!(s && s.ask && s.engine);
        renderAskBar();
      })
      .catch(() => { state.ask.available = false; renderAskBar(); });
    try {
      const es = new EventSource('/api/events?token=' + encodeURIComponent(token));
      es.addEventListener('reload', () => location.reload());
    } catch (e) { /* no live reload */ }
  }

  if (tour.length && !store.get('dbplan.tourOffered', null)) {
    setTimeout(() => {
      showToast('New here? Take the short tour of this map.', [
        { label: 'Start tour', fn: startTour },
        { label: 'Not now', fn: () => { store.set('dbplan.tourOffered', '1'); hideToast(); } },
      ]);
    }, 600);
  }
}

boot();

})();
