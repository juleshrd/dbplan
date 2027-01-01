/* dbplan map page. Plain names first, technical detail one click away.
   All data from plan.json goes into the DOM through textContent only. */
(() => {
'use strict';

/*__TABLES__*/

/* ---------------------------------------------------------------- helpers */

/* The page as served, before the app mutates anything. The export is built
   from this pristine copy, so every element the app looks up is still
   there; the ask bar, tour offer, Migration preview button and token are
   removed. Draft SQL and preview results exist only in memory. */
const pristineHTML = '<!DOCTYPE html>\n' + document.documentElement.outerHTML;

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

/* The right indefinite article for a word: "an address", "a customer". */
function article(word) {
  return /^[aeiou]/i.test(String(word)) ? 'an ' : 'a ';
}

/* Irregular plurals and uncountable words, so the panel sentences stay
   grammatical: "person" becomes "people", "people" and "news" are left
   alone, "status" becomes "statuses". */
const IRREGULAR_PLURAL = { person: 'people', man: 'men', woman: 'women', child: 'children', mouse: 'mice', goose: 'geese', tooth: 'teeth', foot: 'feet' };
const IRREGULAR_SINGULAR = { people: 'person', men: 'man', women: 'woman', children: 'child', mice: 'mouse', geese: 'goose', teeth: 'tooth', feet: 'foot' };
const UNCOUNTABLE = new Set(['news', 'series', 'species', 'information', 'equipment', 'money', 'mail']);

function keepCase(replacement, original) {
  return original.charAt(0) === original.charAt(0).toUpperCase()
    ? replacement.charAt(0).toUpperCase() + replacement.slice(1)
    : replacement;
}

function singular(w) {
  const parts = String(w).split(' ');
  const i = parts.length - 1;
  let s = parts[i];
  const lower = s.toLowerCase();
  if (IRREGULAR_SINGULAR[lower]) s = keepCase(IRREGULAR_SINGULAR[lower], s);
  else if (IRREGULAR_PLURAL[lower] || UNCOUNTABLE.has(lower)) { /* singular already */ }
  else if (/sses$/i.test(s)) s = s.slice(0, -2);
  else if (/ies$/i.test(s) && s.length > 3) s = s.slice(0, -3) + 'y';
  else if (/(x|z|ch|sh)es$/i.test(s)) s = s.slice(0, -2);
  else if (/s$/i.test(s) && s.length > 3 && !/(ss|us|is)$/i.test(s)) s = s.slice(0, -1);
  parts[i] = s;
  return parts.join(' ');
}

/* Words that are already plural are left alone ("orders" stays "orders",
   never "orderses"); the regular rules cover y/ies, s/x/ch/sh endings and
   words like "status". */
function plural(w) {
  const parts = String(w).split(' ');
  const i = parts.length - 1;
  let p = parts[i];
  const lower = p.toLowerCase();
  if (IRREGULAR_PLURAL[lower]) p = keepCase(IRREGULAR_PLURAL[lower], p);
  else if (IRREGULAR_SINGULAR[lower] || UNCOUNTABLE.has(lower)) { /* plural already */ }
  else if (/s$/i.test(p) && p.length > 3 && !/(ss|us|is)$/i.test(p)) { /* plural already */ }
  else if (/[^aeiou]y$/i.test(p)) p = p.slice(0, -1) + 'ies';
  else if (/(s|x|z|ch|sh)$/i.test(p)) p = p + 'es';
  else p = p + 's';
  parts[i] = p;
  return parts.join(' ');
}
/* Does a relation label read as an active-voice verb phrase ("signs in
   with", "belongs to", "is a bag of") rather than a passive one
   ("placed by", "held by")? Active labels join the sentence without
   "is": "Each customer signs in with one sign-in account". */
function labelIsActive(verb) {
  const w = String(verb).split(' ')[0].toLowerCase();
  if (w === 'is') return true;
  return /s$/.test(w) && !/(ss|us|is)$/.test(w);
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
function rlsUnknown(t, field) {
  const unknown = t.rls && Array.isArray(t.rls.unknown) ? t.rls.unknown : [];
  return unknown.filter(u => u && (!field || u.field === field));
}

/* ---------------------------------------------------------------- state */

function defaultView() {
  if (areas.length > 1) return { kind: 'overview', area: null };
  if (areas.length === 1) return { kind: 'area', area: areas[0].id };
  return { kind: 'all', area: null };
}

const state = {
  view: { kind: 'init', area: null },
  sel: null,
  hoverId: null,
  mode: store.get('dbplan.mode', 'simple') === 'developer' ? 'developer' : 'simple',
  panel: null,
  impact: null,
  expanded: new Set(),
  dismissed: new Set(),
  player: null,
  callouts: [],
  calloutBoxes: [],
  ask: { history: [], busy: false, tables: [], available: false, lastQuestion: '', ctrl: null },
  preview: { sql: '', busy: false, ctrl: null, seq: 0, result: null, error: '', reviewIndex: 0, mapFocus: null },
  search: { items: [], active: 0 },
  transform: { x: 0, y: 0, k: 1 },
  autoFit: true,
  compact: false,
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
  if (kind === 'all' || kind === 'tables') view = { kind, area: null };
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
  if (before !== after) {
    state.autoFit = true;
    state.impact = null;
    state.callouts = [];
    state.compact = false;
  }
  const h = hashFor();
  if (location.hash !== h) { suppressHash = true; location.hash = h; }
  renderAll();
}

function applyHash() {
  const parsed = parseHash();
  const viewChanged = parsed.view.kind !== state.view.kind || parsed.view.area !== state.view.area;
  const selChanged = parsed.sel !== state.sel;
  const hadTablePanel = !!(state.panel && state.panel.kind === 'table');
  state.view = parsed.view;
  state.sel = parsed.sel;
  // the hash is the single source of truth: a selection opens its panel
  if (parsed.sel) state.panel = { kind: 'table', id: parsed.sel };
  else if (hadTablePanel) state.panel = null;
  const hasTablePanel = !!(state.panel && state.panel.kind === 'table');
  if (viewChanged) {
    state.autoFit = true;
    state.impact = null;
    state.callouts = [];
    state.compact = false;
    renderAll();
    afterPanelToggle();
    return true;
  }
  if (selChanged || hadTablePanel !== hasTablePanel) {
    if (state.view.kind === 'tables') renderTablesCatalog();
    else applyHighlight();
    renderPanel();
    renderBreadcrumb();
    renderCallouts();
    afterPanelToggle();
  }
  return false;
}

window.addEventListener('hashchange', () => {
  if (suppressHash) { suppressHash = false; return; }
  applyHash();
});

/* ---------------------------------------------------------------- theme and mode */

function setTheme(theme, persist = true) {
  document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'light';
  if (persist) store.set('dbplan.theme', document.documentElement.dataset.theme);
  const dark = document.documentElement.dataset.theme === 'dark';
  const btn = $('#btn-theme');
  if (btn) btn.setAttribute('aria-label', dark ? 'Switch to paper' : 'Switch to blueprint');
  const status = $('#theme-status-value');
  if (status) status.textContent = dark ? 'Blueprint' : 'Paper';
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
    b.setAttribute('aria-checked', b.dataset.mode === state.mode ? 'true' : 'false');
  }
}

/* ---------------------------------------------------------------- transform: pan and zoom */

/* Room outline rects in layer coordinates, registered by drawEdges. */
let outlineRects = [];

/* Snaps every room outline to the device pixel grid for the current
   transform: a 1.5px stroke stays exactly 1.5px and crisp at any zoom,
   instead of blurring or doubling on fractional pixels. */
function snapOutlines() {
  if (!outlineRects.length) return;
  const t = state.transform;
  const dpr = window.devicePixelRatio || 1;
  // a stroke is crispest centred on a half device pixel
  const snap = (v) => (Math.round(v * dpr - 0.5) + 0.5) / dpr;
  for (const r of outlineRects) {
    const x0 = snap(t.x + r.x * t.k);
    const y0 = snap(t.y + r.y * t.k);
    const x1 = snap(t.x + (r.x + r.w) * t.k);
    const y1 = snap(t.y + (r.y + r.h) * t.k);
    r.el.setAttribute('x', (x0 - t.x) / t.k);
    r.el.setAttribute('y', (y0 - t.y) / t.k);
    r.el.setAttribute('width', Math.max(0, (x1 - x0) / t.k));
    r.el.setAttribute('height', Math.max(0, (y1 - y0) / t.k));
  }
}

function applyTransform(anim) {
  const t = state.transform;
  layer.style.transform = 'translate(' + t.x + 'px, ' + t.y + 'px) scale(' + t.k + ')';
  const grid = 24 * t.k;
  canvas.style.backgroundSize = grid + 'px ' + grid + 'px';
  canvas.style.backgroundPosition = t.x + 'px ' + t.y + 'px';
  // below this spacing the dots read as noise, not paper
  canvas.style.backgroundImage = grid < 6 ? 'none' : '';
  snapOutlines();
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
  userZoomChanged();
}

function panBy(dx, dy) {
  state.transform.x += dx;
  state.transform.y += dy;
  applyTransform(false);
}

function isTouchLayout() {
  try { return window.matchMedia('(pointer: coarse), (max-width: 720px)').matches; }
  catch (e) { return canvas.clientWidth <= 720; }
}

/* The part of the canvas not covered by floating controls: the bottom
   stack (tour offer, player, ask bar), on phones the top band with the
   view switch and the Fit button, and on wide screens the right edge,
   which keeps clear of the zoom buttons. */
function freeRect() {
  const r = { x: 0, y: 0, w: canvas.clientWidth, h: canvas.clientHeight };
  const touch = isTouchLayout();
  // On a phone, an active preview map focus turns the panel into a lower
  // sheet. The map and the review are both visible; the covered ask bar is
  // not also subtracted from the free space.
  const previewPeek = touch && !panelEl.hidden && panelEl.classList.contains('preview-map-focused');
  const stack = $('#bottom-stack');
  if (stack && !previewPeek) {
    const sh = stack.offsetHeight;
    if (sh > 0) r.h -= sh + 16 + 14;
  }
  if (touch) {
    const top = previewPeek ? 64 : 112;
    r.y += top;
    r.h -= top;
  } else {
    const zoom = $('#zoom-controls');
    if (zoom && zoom.offsetWidth) r.w -= zoom.offsetWidth + 24;
  }
  if (previewPeek) r.h -= panelEl.offsetHeight;
  if (r.w < 60) r.w = 60;
  if (r.h < 60) r.h = 60;
  return r;
}

/* Compact cards when the zoom is low. Hysteresis around 0.55 so a fit
   cannot flip back and forth. A fit only ever switches INTO compact (a
   fit is a zoomed-out action); leaving compact happens on manual zoom,
   which never re-fits, so the two cannot feed each other. */
const COMPACT_ENTER = 0.5;
const COMPACT_EXIT = 0.62;
let compactTimer = null;

function viewHasCards() {
  const k = state.view.kind;
  return k === 'all' || k === 'area' || k === 'recent';
}

function userZoomChanged() {
  if (!state.layout || !viewHasCards()) return;
  const k = state.transform.k;
  const want = state.compact ? k <= COMPACT_EXIT : k < COMPACT_ENTER;
  if (want === state.compact) return;
  state.compact = want;
  layer.classList.toggle('compact', want);
  clearTimeout(compactTimer);
  compactTimer = setTimeout(() => {
    // re-lay out with the new card sizes, keeping the view centre still
    const f = freeRect();
    const t = state.transform;
    const cx = (f.x + f.w / 2 - t.x) / t.k;
    const cy = (f.y + f.h / 2 - t.y) / t.k;
    renderCanvas().then(() => {
      // the player re-frames its step at the end of the re-layout
      if (state.player) return;
      const t2 = state.transform;
      t2.x = f.x + f.w / 2 - cx * t2.k;
      t2.y = f.y + f.h / 2 - cy * t2.k;
      applyTransform(true);
    });
  }, 140);
}

async function fitView(anim) {
  const L = state.layout;
  if (!L || !L.w || !L.h) return;
  const f = freeRect();
  const pad = 20;
  const bw = L.cw || L.w;
  const bh = L.ch || L.h;
  const bx = L.cx || 0;
  const by = L.cy || 0;
  // a fit never yields an empty view: without content there is nothing to do
  if (!bw || !bh) return;
  const fitK = Math.min((f.w - 2 * pad) / bw, (f.h - 2 * pad) / bh);
  const phoneOverview = isTouchLayout() && state.view.kind === 'overview';
  let k = clamp(fitK, 0.05, 1.15);
  if (phoneOverview) {
    // phones fit the width, never below 0.8, and start at the top
    k = clamp((f.w - 2 * pad) / bw, 0.8, 1.15);
  } else if (state.view.kind === 'area' && k < 0.6) {
    // an area never fits below 0.6: start there from the top left, pan
    k = 0.6;
  }
  if (!state.compact && viewHasCards() && k < COMPACT_ENTER && state.view.kind !== 'area') {
    state.compact = true;
    layer.classList.add('compact');
    await renderCanvas();
    return;
  }
  let x;
  let y;
  if (phoneOverview) {
    x = f.x + (f.w - bw * k) / 2 - bx * k;
    y = f.y + pad - by * k;
  } else if (state.view.kind === 'area' && fitK < 0.6) {
    x = f.x + pad - bx * k;
    y = f.y + pad - by * k;
  } else {
    x = f.x + (f.w - bw * k) / 2 - bx * k;
    y = f.y + (f.h - bh * k) / 2 - by * k;
  }
  state.transform = { x, y, k };
  applyTransform(anim);
}

/* Pan the smallest amount that brings the selection back into the free
   space, so an open panel never hides what is selected. */
function ensureVisible(anim) {
  const L = state.layout;
  const focusId = previewMapFocus() || state.sel;
  if (!L || !focusId) return;
  const p = L.positions.get('n:' + focusId);
  if (!p) return;
  const f = freeRect();
  const t = state.transform;
  const m = 20;
  const x0 = t.x + p.x * t.k;
  const y0 = t.y + p.y * t.k;
  const x1 = x0 + p.w * t.k;
  const y1 = y0 + p.h * t.k;
  let dx = 0;
  let dy = 0;
  if (x0 < f.x + m) dx = f.x + m - x0;
  else if (x1 > f.x + f.w - m) dx = f.x + f.w - m - x1;
  if (y0 < f.y + m) dy = f.y + m - y0;
  else if (y1 > f.y + f.h - m) dy = f.y + f.h - m - y1;
  if (dx || dy) {
    t.x += dx;
    t.y += dy;
    applyTransform(anim);
  }
}

function afterPanelToggle() {
  if (!ready || !state.layout) return;
  if (state.autoFit) fitView(true);
  else ensureVisible(true);
}

/* Frame the current step of the player: the card and its callout centred
   in the free space (between the top bar and the top of the player, minus
   an open panel), at a readable zoom that still shows the neighbouring
   cards. The zoom never grows past full size and never shrinks below what
   keeps the box inside the free space, so no card of the step can end up
   behind the player or the ask bar. */
function frameStep() {
  const L = state.layout;
  const p = state.player;
  if (!L || !p) return;
  const step = p.steps[p.i];
  if (!step) return;
  const card = L.positions.get('n:' + step.table);
  if (!card) return;
  const f = freeRect();
  // the box to frame: the card and the callout of this step, in map units
  let x0 = card.x;
  let y0 = card.y;
  let x1 = card.x + card.w;
  let y1 = card.y + card.h;
  for (const b of state.calloutBoxes) {
    if (b.kind !== 'player' || b.table !== step.table) continue;
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  const bw = Math.max(1, x1 - x0);
  const bh = Math.max(1, y1 - y0);
  const pad = 32;
  const fitK = Math.min((f.w - 2 * pad) / bw, (f.h - 2 * pad) / bh);
  const k = clamp(Math.min(fitK, 1.15), 0.1, 1.15);
  state.transform = {
    x: f.x + f.w / 2 - (x0 + bw / 2) * k,
    y: f.y + f.h / 2 - (y0 + bh / 2) * k,
    k,
  };
  applyTransform(true);
  // sync the compact mode with the zoom, but never enter compact from
  // here: smaller cards would change the fit and feed back into this
  // zoom choice
  if (state.compact || k >= COMPACT_ENTER) userZoomChanged();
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

/* The free space changes with the bottom stack (the ask progress line,
   the tour offer, a longer note on phones): while the player runs,
   re-frame the step when the stack changes size. */
if (typeof ResizeObserver === 'function') {
  new ResizeObserver(() => {
    if (!state.player) return;
    frameStep();
    renderCallouts();
    frameStep();
  }).observe($('#bottom-stack'));
}

/* The canvas also changes size when a side panel opens or closes, without
   a window resize. Re-fit (or keep the selection visible) on every change. */
let lastCW = 0;
let lastCH = 0;
function watchCanvas() {
  lastCW = canvas.clientWidth;
  lastCH = canvas.clientHeight;
  if (typeof ResizeObserver !== 'function') return;
  const ro = new ResizeObserver(debounce(() => {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w === lastCW && h === lastCH) return;
    lastCW = w;
    lastCH = h;
    if (!ready) return;
    if (state.player) {
      // the player frames its step in the free space the new size leaves
      frameStep();
      renderCallouts();
      frameStep();
      return;
    }
    if (state.autoFit) {
      // the overview packs rooms for the space available, so it re-packs
      if (state.view.kind === 'overview') renderCanvas();
      else fitView(false);
    } else ensureVisible(false);
  }, 150));
  ro.observe(canvas);
}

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
  const rlsUncertain = rlsUnknown(t).length > 0;
  if (t.kind === 'view') bits.push('view');
  if (t.external) bits.push('external');
  if (rlsUncertain) bits.push('row level security uncertain');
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
        const dev = state.mode === 'developer';
        // one line per column: a fixed 16px marker column, then the text
        // cut with an ellipsis; the constraint words live in the panel
        // and in this tooltip, on the card the marker is enough
        const mark = el('span', 'col-mark');
        const flag = el('span', 'col-flag ' + (isPk ? 'pk' : c.foreignKey ? 'fk' : c.unique ? 'uq' : 'none'));
        if (!isPk && !c.foreignKey && !c.unique) flag.style.visibility = 'hidden';
        mark.appendChild(flag);
        row.appendChild(mark);
        if (dev) {
          row.appendChild(el('span', 'col-text mono', c.name));
          row.appendChild(el('span', 'col-type', c.type));
        } else {
          row.appendChild(el('span', 'col-text', c.description || humanize(c.name)));
        }
        const words = [];
        if (isPk) words.push('primary key');
        if (c.foreignKey) words.push('references ' + c.foreignKey.table);
        if (!c.nullable) words.push('required');
        if (c.unique) words.push('unique');
        if (c.generated) words.push('generated');
        row.title = c.name + ' · ' + c.type + (words.length ? ' · ' + words.join(', ') : '');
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
  if (rlsUncertain) foot.appendChild(tag('RLS uncertain', 'plain'));
  if (!foot.childNodes.length) foot.appendChild(el('span', 'foot-item', (t.columns || []).length + ' columns'));
  card.appendChild(foot);

  card.addEventListener('click', () => { rememberFocus(card); selectTable(t.id); });
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); rememberFocus(card); selectTable(t.id); }
  });
  // in the All tables view, resting the pointer on a card previews its
  // lines (after a short delay, so sweeping the mouse does not flash)
  card.addEventListener('pointerenter', (e) => {
    if (e.pointerType !== 'touch') scheduleHover(t.id);
  });
  card.addEventListener('pointerleave', (e) => {
    if (e.pointerType !== 'touch') clearHover();
  });
  return card;
}

/* The All tables view is a technical schema, not a plain-language card
   view. Keep rows in schema order and retain them for column-accurate edges. */
const schemaColumnRows = new WeakMap();
function schemaColumnKey(name) {
  return String(name == null ? '' : name);
}

function schemaTableCard(t) {
  const kind = t.kind === 'view' || t.kind === 'materialized_view' ? ' view' : '';
  const card = el('div', 'card schema-card' + kind + (t.external ? ' external' : ''));
  card.setAttribute('data-testid', 'table-card');
  card.setAttribute('data-table', t.id);
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  const technicalName = realName(t);
  const bits = [technicalName];
  if (label(t) !== technicalName) bits.push(label(t));
  if (t.kind === 'view') bits.push('view');
  if (t.kind === 'materialized_view') bits.push('materialized view');
  if (t.external) bits.push('external');
  if (rlsUnknown(t).length) bits.push('row level security uncertain');
  const af = activeFindings(t);
  if (af.length) bits.push(af.length + (af.length === 1 ? ' issue' : ' issues'));
  if (t.recent) bits.push(t.recent.change === 'new' ? 'new' : 'changed');
  card.setAttribute('aria-label', bits.join(', ') + '. Open details.');
  card.title = label(t) + ' · ' + technicalName;

  const head = el('div', 'schema-card-head');
  head.appendChild(el('span', 'card-label mono', technicalName));
  if (t.kind === 'view' || t.kind === 'materialized_view' || t.external) {
    head.appendChild(el('span', 'schema-card-kind', t.external ? 'external' : t.kind === 'view' ? 'view' : 'mat view'));
  }
  card.appendChild(head);

  const columns = Array.isArray(t.columns) ? t.columns : [];
  const hasDeclaredFks = Array.isArray(t.foreignKeys);
  const pk = new Set((t.primaryKey || []).map(schemaColumnKey));
  const fks = new Map();
  const addFk = (name, ref) => {
    if (!ref || !ref.table) return;
    const key = schemaColumnKey(name);
    if (!fks.has(key)) fks.set(key, []);
    const list = fks.get(key);
    if (!list.some(x => x.table === ref.table && x.column === ref.column)) list.push(ref);
  };
  for (const fk of (t.foreignKeys || [])) {
    const from = fk.columns || [];
    const to = fk.refColumns || [];
    for (let i = 0; i < from.length; i++) addFk(from[i], { table: fk.refTable, column: to[i] == null ? null : to[i] });
  }
  const uniques = new Set();
  for (const u of (t.uniques || [])) {
    const cols = u.columns || [];
    if (cols.length === 1) uniques.add(schemaColumnKey(cols[0]));
  }
  for (const c of columns) {
    const key = schemaColumnKey(c.name);
    if (c.primaryKey) pk.add(key);
    if (c.unique) uniques.add(key);
    // plan.column.foreignKey is a convenience projection; the declared
    // constraint list is authoritative when quoted names differ only by case.
    if (!hasDeclaredFks && c.foreignKey) addFk(c.name, c.foreignKey);
  }

  if (columns.length) {
    const list = el('div', 'card-cols schema-card-cols');
    const rows = new Map();
    for (const c of columns) {
      const key = schemaColumnKey(c.name);
      const refs = fks.get(key) || [];
      const isPk = pk.has(key);
      const isFk = refs.length > 0;
      const isUq = uniques.has(key);
      const keys = [];
      if (isPk) keys.push('pk');
      if (isFk) keys.push('fk');
      if (isUq) keys.push('uq');
      const row = el('div', 'card-col schema-card-col');
      row.setAttribute('data-testid', 'schema-column');
      row.setAttribute('data-schema-column', String(c.name));
      row.setAttribute('data-keys', keys.join(' '));
      const mark = el('span', 'col-mark');
      const marker = (cls, text, title) => {
        const flag = el('span', 'col-flag schema-key ' + cls, text);
        flag.title = title;
        mark.appendChild(flag);
      };
      if (isPk) marker('pk', 'PK', 'Primary key');
      if (isFk) marker('fk', 'FK', 'Foreign key' + (refs.length > 1 ? 's' : ''));
      if (isUq) marker('uq', 'UQ', 'Unique');
      row.appendChild(mark);
      row.appendChild(el('span', 'col-text mono', String(c.name)));
      row.appendChild(el('span', 'col-type', String(c.type || '')));
      const words = [String(c.name) + ' · ' + String(c.type || '')];
      if (isPk) words.push('primary key');
      for (const ref of refs) {
        const target = byId.get(ref.table);
        words.push('references ' + (target ? realName(target) : ref.table) + (ref.column ? '.' + ref.column : ''));
      }
      if (!c.nullable) words.push('required');
      if (isUq) words.push('unique');
      if (c.generated) words.push('generated');
      row.title = words.join(' · ');
      rows.set(key, row);
      list.appendChild(row);
    }
    schemaColumnRows.set(card, rows);
    card.appendChild(list);
  }

  const foot = el('div', 'card-foot schema-card-foot');
  if (af.length) {
    const high = af.some(f => f.severity === 'high');
    const med = af.some(f => f.severity === 'medium');
    foot.appendChild(el('span', 'foot-item ' + (high ? 'issues-high' : med ? 'issues-medium' : ''),
      af.length + (af.length === 1 ? ' issue' : ' issues')));
  }
  if (t.recent) foot.appendChild(tag(t.recent.change === 'new' ? 'New' : 'Changed', 'green'));
  if (foot.childNodes.length) card.appendChild(foot);

  card.addEventListener('click', () => { rememberFocus(card); selectTable(t.id); });
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); rememberFocus(card); selectTable(t.id); }
  });
  card.addEventListener('pointerenter', (e) => {
    if (e.pointerType !== 'touch') scheduleHover(t.id);
  });
  card.addEventListener('pointerleave', (e) => {
    if (e.pointerType !== 'touch') clearHover();
  });
  return card;
}

/* Overview room: an area as a real room on the floor plan. Name and
   one-line summary at the top, its tables by plain name, counts in the
   foot. A table name opens the area with that table selected. */
function oroomEl(a) {
  const room = el('div', 'oroom');
  room.setAttribute('data-testid', 'area-card');
  room.setAttribute('data-area', a.id);
  room.setAttribute('role', 'group');
  const ts = (a.tables || []).map(id => byId.get(id)).filter(Boolean);
  const af = ts.reduce((n, t) => n + activeFindings(t).length, 0);
  const high = ts.some(t => activeFindings(t).some(f => f.severity === 'high'));
  const med = ts.some(t => activeFindings(t).some(f => f.severity === 'medium'));
  const changed = ts.filter(t => t.recent).length;
  room.setAttribute('aria-label', 'Area ' + a.name + ', ' + ts.length + (ts.length === 1 ? ' table' : ' tables'));

  const head = el('button', 'oroom-head');
  head.type = 'button';
  head.appendChild(el('span', 'oroom-name', a.name));
  if (a.summary) head.appendChild(el('span', 'oroom-summary', a.summary));
  head.addEventListener('click', () => openArea(a.id));
  room.appendChild(head);

  if (ts.length) {
    const list = el('div', 'oroom-tables');
    for (const t of ts.slice(0, 6)) {
      const dev = state.mode === 'developer';
      const b = el('button', 'oroom-table' + (dev ? ' mono' : ''), dev ? realName(t) : label(t));
      b.type = 'button';
      b.setAttribute('data-table', t.id);
      b.title = dev ? label(t) : realName(t);
      b.addEventListener('click', () => selectTable(t.id));
      list.appendChild(b);
    }
    if (ts.length > 6) {
      const more = el('button', 'oroom-table oroom-more', '+ ' + (ts.length - 6) + ' more');
      more.type = 'button';
      more.addEventListener('click', () => openArea(a.id));
      list.appendChild(more);
    }
    room.appendChild(list);
  }

  const foot = el('div', 'oroom-foot');
  foot.appendChild(el('span', null, ts.length + (ts.length === 1 ? ' table' : ' tables')));
  if (af) foot.appendChild(el('span', high ? 'issues-high' : med ? 'issues-medium' : '', af + (af === 1 ? ' issue' : ' issues')));
  if (changed) foot.appendChild(el('span', 'changed', changed + ' changed'));
  room.appendChild(foot);
  return room;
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
    // on phones a room spans the width of the screen minus margins
    const roomW = isTouchLayout() ? clamp(freeRect().w - 32, 280, 420) : 420;
    for (const a of areas) {
      const room = oroomEl(a);
      room.style.width = roomW + 'px';
      const c = addCard('area:' + a.id, room, { w: roomW, h: 200, area: a.id, oroom: true });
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
        { label: String(n), title: n + (n === 1 ? ' link' : ' links'), alwaysLabel: true, quiet: true, avoidRooms: true, aggFrom: parts[0], aggTo: parts[1] });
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
    // linked tables of other areas: those that point here go in one neat
    // column on the left, those pointed at in one column on the right
    const leftIds = new Set();
    const rightIds = new Set();
    for (const tid of (area.tables || [])) {
      for (const r of (relsIn.get(tid) || [])) {
        if (areaOfTable.get(r.from) !== v.area && byId.has(r.from)) leftIds.add(r.from);
      }
    }
    for (const tid of (area.tables || [])) {
      for (const r of (relsOut.get(tid) || [])) {
        if (areaOfTable.get(r.to) !== v.area && byId.has(r.to) && !leftIds.has(r.to)) rightIds.add(r.to);
      }
    }
    const byLabel = (x, y) => label(byId.get(x)).localeCompare(label(byId.get(y)));
    for (const gid of Array.from(leftIds).sort(byLabel)) {
      const t = byId.get(gid);
      const card = tableCard(t, { ghost: true });
      const c = addCard('n:' + t.id, card, { table: t.id, ghost: true, side: 'left', w: 180 });
      spec.loose.push(c);
    }
    for (const gid of Array.from(rightIds).sort(byLabel)) {
      const t = byId.get(gid);
      const card = tableCard(t, { ghost: true });
      const c = addCard('n:' + t.id, card, { table: t.id, ghost: true, side: 'right', w: 180 });
      spec.loose.push(c);
    }
    const ghostIds = new Set(Array.from(leftIds).concat(Array.from(rightIds)));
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

  // All tables is the schema canvas. Area rooms remain in Overview and Area.
  for (const t of tables) {
    const card = schemaTableCard(t);
    spec.loose.push(addCard('n:' + t.id, card, { table: t.id, schema: true, w: 280, h: 120 }));
  }
  for (const r of relations) {
    if (!byId.has(r.from) || !byId.has(r.to)) continue;
    const declared = r.kind !== 'reads' && !r.inferred;
    const fromCols = declared && Array.isArray(r.fromColumns) ? r.fromColumns : [];
    const toCols = declared && Array.isArray(r.toColumns) ? r.toColumns : [];
    // Composite routes are allocated only here, never in Area or Recent.
    const parts = declared ? Math.max(1, fromCols.length, toCols.length) : 1;
    for (let i = 0; i < parts; i++) {
      const opts = Object.assign(edgeOpts(r), {
        relationId: r.id,
        fromColumn: declared && i < fromCols.length ? fromCols[i] : null,
        toColumn: declared && i < toCols.length ? toCols[i] : null,
        compositeIndex: i,
        compositeCount: parts,
        label: i === 0 ? (r.label || '') : '',
      });
      addEdge(i === 0 ? 'e:' + r.id : 'e:' + r.id + ':' + (i + 1), 'n:' + r.from, 'n:' + r.to, r, opts);
    }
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
  'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
  'elk.edgeRouting': 'ORTHOGONAL',
};
const ROOM_PADDING = '[top=76,left=24,right=24,bottom=24]';
const ROOM_PADDING_COMPACT = '[top=54,left=18,right=18,bottom=18]';

/* Tighter spacing in compact mode and generally: less empty space between
   rooms than the first version had. */
function elkSpacing() {
  return state.compact ? {
    'elk.padding': '[top=20,left=20,right=20,bottom=20]',
    'elk.spacing.nodeNode': '18',
    'elk.layered.spacing.nodeNodeBetweenLayers': '36',
    'elk.layered.spacing.edgeNodeBetweenLayers': '14',
  } : {
    'elk.padding': '[top=32,left=32,right=32,bottom=32]',
    'elk.spacing.nodeNode': '26',
    'elk.layered.spacing.nodeNodeBetweenLayers': '56',
    'elk.layered.spacing.edgeNodeBetweenLayers': '22',
  };
}

let elk = null;
try { if (typeof ELK === 'function') elk = new ELK(); } catch (e) { elk = null; }

function buildElkGraph(spec, optsOverride) {
  const children = [];
  for (const room of spec.rooms) {
    children.push({
      id: room.key,
      layoutOptions: {
        'elk.padding': state.compact ? ROOM_PADDING_COMPACT : ROOM_PADDING,
        'elk.spacing.nodeNode': state.compact ? '20' : '28',
      },
      children: room.children.map(c => ({ id: c.key, width: c.w, height: c.h })),
    });
  }
  for (const c of spec.loose) children.push({ id: c.key, width: c.w, height: c.h });
  // one room with its ghosts reads better in rows; many rooms read
  // better side by side on wide screens
  const direction = state.view.kind === 'area' || canvas.clientWidth < 720 ? 'DOWN' : 'RIGHT';
  return {
    id: 'root',
    layoutOptions: Object.assign({}, ELK_BASE, elkSpacing(), { 'elk.direction': direction }, optsOverride || {}),
    children,
    edges: spec.edges.map(e => ({ id: e.key, sources: [e.fromKey], targets: [e.toKey] })),
  };
}

/* Orders keys breadth-first from the best-connected one, so linked
   things tend to sit near each other. */
function bfsOrder(keys, edges) {
  const adj = new Map();
  for (const k of keys) adj.set(k, []);
  for (const e of edges) {
    if (!adj.has(e.fromKey) || !adj.has(e.toKey)) continue;
    adj.get(e.fromKey).push(e.toKey);
    adj.get(e.toKey).push(e.fromKey);
  }
  let root = keys[0];
  let best = -1;
  for (const k of keys) {
    if (adj.get(k).length > best) { best = adj.get(k).length; root = k; }
  }
  const order = [];
  const seen = new Set([root]);
  const queue = [root];
  while (queue.length) {
    const n = queue.shift();
    order.push(n);
    for (const m of adj.get(n)) if (!seen.has(m)) { seen.add(m); queue.push(m); }
  }
  for (const k of keys) if (!seen.has(k)) order.push(k);
  return order;
}

/* Packs items into rows that fill a target width, rows centred.
   Returns placed positions and the total size. */
function packItems(items, targetWidth, gap, pad) {
  const rows = [];
  let row = [];
  let rowW = 0;
  for (const it of items) {
    const add = row.length ? gap + it.w : it.w;
    if (row.length && rowW + add > targetWidth) { rows.push({ items: row, w: rowW }); row = []; rowW = 0; }
    rowW += row.length ? gap + it.w : it.w;
    row.push(it);
  }
  if (row.length) rows.push({ items: row, w: rowW });
  if (!rows.length) return { placed: new Map(), width: 0, height: 0 };
  const maxRowW = Math.max.apply(null, rows.map(r => r.w));
  const placed = new Map();
  let y = pad;
  for (const r of rows) {
    const rowH = Math.max.apply(null, r.items.map(c => c.h));
    let x = pad + (maxRowW - r.w) / 2;
    for (const c of r.items) {
      placed.set(c.key, { x, y, w: c.w, h: c.h });
      x += c.w + gap;
    }
    y += rowH + gap;
  }
  return { placed, width: maxRowW + 2 * pad, height: y - gap + pad };
}

/* Layout for the card views (area, all tables, recent): cards packed in
   rows inside their rooms, rooms packed in rows on the root. Deterministic
   and fast even with 150 tables; edges are routed afterwards. Returns an
   ELK-shaped result without edge sections. */
function packCardView(spec) {
  const f = freeRect();
  const gap = state.compact ? 24 : 44;
  // the outer pad leaves room for ring lanes around the plan
  const pad = 36;
  const roomPadX = state.compact ? 24 : 32;
  const roomPadTop = state.compact ? 54 : 76;
  const roomPadBottom = state.compact ? 24 : 28;
  const cardTarget = state.compact ? 560 : 600;
  const keyRoom = new Map();
  for (const room of spec.rooms) for (const c of room.children) keyRoom.set(c.key, room.key);
  const roomEdges = spec.edges.map(e => ({
    fromKey: keyRoom.get(e.fromKey) || e.fromKey,
    toKey: keyRoom.get(e.toKey) || e.toKey,
  }));
  const roomKeys = spec.rooms.map(r => r.key);
  const looseKeys = spec.loose.map(c => c.key);
  const rootOrder = bfsOrder(roomKeys.concat(looseKeys), roomEdges);

  const roomItems = new Map();
  for (const room of spec.rooms) {
    const order = bfsOrder(room.children.map(c => c.key), spec.edges);
    const byKey = new Map(room.children.map(c => [c.key, c]));
    const items = order.map(k => ({ key: k, w: byKey.get(k).w, h: byKey.get(k).h }));
    const inner = packItems(items, cardTarget, gap, 0);
    roomItems.set(room.key, {
      key: room.key,
      w: inner.width + 2 * roomPadX,
      h: inner.height + roomPadTop + roomPadBottom,
      inner,
    });
  }
  const looseByKey = new Map(spec.loose.map(c => [c.key, c]));
  const rootItems = rootOrder.map(k => {
    if (roomItems.has(k)) { const r = roomItems.get(k); return { key: k, w: r.w, h: r.h }; }
    const c = looseByKey.get(k);
    return { key: k, w: c.w, h: c.h };
  });
  const root = packItems(rootItems, Math.max(320, f.w - 2 * pad), 32, pad);

  const result = { width: root.width, height: root.height, children: [], edges: [] };
  for (const k of rootOrder) {
    const p = root.placed.get(k);
    if (!p) continue;
    if (roomItems.has(k)) {
      const ri = roomItems.get(k);
      const kids = [];
      for (const [ck, cp] of ri.inner.placed) {
        // child coordinates are relative to the room, like ELK's
        kids.push({ id: ck, x: roomPadX + cp.x, y: roomPadTop + cp.y, width: cp.w, height: cp.h });
      }
      result.children.push({ id: k, x: p.x, y: p.y, width: p.w, height: p.h, children: kids });
    } else {
      result.children.push({ id: k, x: p.x, y: p.y, width: p.w, height: p.h });
    }
  }
  return result;
}

/* Area view: the room's tables in a grid of 2 to 4 columns, the linked
   tables of other areas in one neat column on the left (those that point
   here) and one on the right (those pointed at). Several column counts
   are tried and the arrangement with the largest fitted zoom wins, like
   the overview does. Edges are routed afterwards by routeAllEdges. */
function layoutAreaView(spec) {
  const room = spec.rooms[0];
  if (!room || !room.children.length) return packCardView(spec);
  const f = freeRect();
  const gap = state.compact ? 30 : 44;
  const roomPadX = state.compact ? 24 : 32;
  const roomPadTop = state.compact ? 54 : 76;
  const roomPadBottom = state.compact ? 18 : 24;
  const rootGap = 56;
  const colGap = 14;
  // linked tables tend to sit near each other
  const order = bfsOrder(room.children.map(c => c.key), spec.edges);
  const byKey = new Map(room.children.map(c => [c.key, c]));
  const children = order.map(k => byKey.get(k));
  const left = spec.loose.filter(c => c.side === 'left');
  const right = spec.loose.filter(c => c.side === 'right');
  const stackH = (list) => list.reduce((n, c) => n + c.h, 0) + Math.max(0, list.length - 1) * colGap;
  const maxW = (list) => list.length ? Math.max.apply(null, list.map(c => c.w)) : 0;
  const leftW = maxW(left);
  const rightW = maxW(right);
  let best = null;
  let bestK = -1;
  const n = children.length;
  for (let cols = 2; cols <= 4; cols++) {
    const c2 = Math.min(cols, Math.max(1, n));
    const rows = [];
    for (let i = 0; i < n; i += c2) rows.push(children.slice(i, i + c2));
    const rowHs = rows.map(r => Math.max.apply(null, r.map(c => c.h)));
    const rowWs = rows.map(r => r.reduce((s, c) => s + c.w, 0) + (r.length - 1) * gap);
    const innerW = Math.max.apply(null, rowWs);
    const innerH = rowHs.reduce((s, h) => s + h, 0) + (rows.length - 1) * gap;
    const roomW = innerW + 2 * roomPadX;
    const roomH = innerH + roomPadTop + roomPadBottom;
    const totalW = leftW + (leftW ? rootGap : 0) + roomW + (rightW ? rootGap : 0) + rightW;
    const totalH = Math.max(roomH, stackH(left), stackH(right));
    const k = Math.min((f.w - 40) / totalW, (f.h - 40) / totalH);
    if (k <= bestK) continue;
    bestK = k;
    const nodes = [];
    let x = 0;
    if (left.length) {
      let y = (totalH - stackH(left)) / 2;
      for (const c of left) {
        nodes.push({ id: c.key, x, y, width: c.w, height: c.h });
        y += c.h + colGap;
      }
      x += leftW + rootGap;
    }
    const roomX = x;
    const kids = [];
    let ry = roomPadTop;
    for (let r = 0; r < rows.length; r++) {
      let rx = roomPadX + (innerW - rowWs[r]) / 2;
      for (const c of rows[r]) {
        kids.push({ id: c.key, x: rx, y: ry, width: c.w, height: c.h });
        rx += c.w + gap;
      }
      ry += rowHs[r] + gap;
    }
    nodes.push({ id: room.key, x: roomX, y: (totalH - roomH) / 2, width: roomW, height: roomH, children: kids });
    x = roomX + roomW + (rightW ? rootGap : 0);
    if (right.length) {
      let y = (totalH - stackH(right)) / 2;
      for (const c of right) {
        nodes.push({ id: c.key, x, y, width: c.w, height: c.h });
        y += c.h + colGap;
      }
    }
    // a margin around the arrangement leaves room for ring lanes
    const M = 36;
    for (const n of nodes) { n.x += M; n.y += M; }
    best = { width: totalW + 2 * M, height: totalH + 2 * M, children: nodes, edges: [] };
  }
  return best || packCardView(spec);
}

/* Bounding box of the drawn nodes of a layout result. */
function contentBox(r) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const walk = (n) => {
    if (n.width && n.height) {
      minX = Math.min(minX, n.x || 0);
      minY = Math.min(minY, n.y || 0);
      maxX = Math.max(maxX, (n.x || 0) + n.width);
      maxY = Math.max(maxY, (n.y || 0) + n.height);
    }
    for (const c of (n.children || [])) walk(c);
  };
  walk(r);
  return minX < maxX ? { w: maxX - minX, h: maxY - minY } : { w: r.width, h: r.height };
}

/* Overview: try several settings (ELK layered with direction RIGHT and
   DOWN, aspect ratio, layer wrapping, ELK rectpacking, and row packings
   at several target widths) and keep the one whose fitted zoom is largest
   for the space really available. ELK settings are only tried for small
   plans, where they are fast; packings do not route edges, those are
   routed afterwards by routeAllEdges. */
async function bestOverviewLayout(spec) {
  const f = freeRect();
  const aspect = (f.w / Math.max(1, f.h)).toFixed(2);
  const phone = isTouchLayout();
  let best = null;
  let bestK = -1;
  const consider = (r) => {
    if (!r || !r.width || !r.height) return;
    const box = contentBox(r);
    // phones fit the width and start at the top; wide screens fit both
    const k = phone ? (f.w - 40) / box.w : Math.min((f.w - 40) / box.w, (f.h - 40) / box.h);
    if (k > bestK) { bestK = k; best = r; }
  };
  const layered = {
    'elk.algorithm': 'layered',
    'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
    'elk.edgeRouting': 'ORTHOGONAL',
    'elk.padding': '[top=24,left=24,right=24,bottom=24]',
    'elk.spacing.nodeNode': '64',
    'elk.layered.spacing.nodeNodeBetweenLayers': '88',
    'elk.layered.spacing.edgeNodeBetweenLayers': '20',
  };
  const tryElk = async (opts) => {
    try { consider(await elk.layout(buildElkGraph(spec, opts))); } catch (e) { /* next setting */ }
  };
  // direction RIGHT and DOWN are always tried on small plans
  if (elk && spec.loose.length <= 6) {
    await tryElk(Object.assign({}, layered, { 'elk.direction': 'RIGHT' }));
    await tryElk(Object.assign({}, layered, { 'elk.direction': 'DOWN' }));
  }
  // row packings at several target widths; the gap leaves corridors wide
  // enough for the lines between rooms to each get their own track
  const gap = 64;
  const pad = 16;
  const order = bfsOrder(spec.loose.map(c => c.key), spec.edges);
  const byKey = new Map(spec.loose.map(c => [c.key, c]));
  const items = order.map(k => ({ key: k, w: byKey.get(k).w, h: byKey.get(k).h }));
  for (const factor of [1, 0.8, 0.62, 0.45]) {
    const packed = packItems(items, Math.max(320, (f.w - 2 * pad) * factor), gap, pad);
    if (!packed.placed.size) continue;
    const children = [];
    for (const [k, p] of packed.placed) {
      const c = byKey.get(k);
      children.push({ id: k, x: p.x, y: p.y, width: c.w, height: c.h });
    }
    consider({ width: packed.width, height: packed.height, children, edges: [] });
  }
  // aspect ratio and layer wrapping only when packing alone does not
  // already fill the space, and only where ELK is fast (small plans)
  if (elk && spec.loose.length <= 6 && bestK < 0.95) {
    await tryElk(Object.assign({}, layered, { 'elk.direction': 'RIGHT', 'elk.aspectRatio': aspect }));
    await tryElk(Object.assign({}, layered, { 'elk.direction': 'DOWN', 'elk.aspectRatio': aspect }));
    await tryElk(Object.assign({}, layered, { 'elk.direction': 'RIGHT', 'elk.layered.wrapping.strategy': 'SINGLE_EDGE' }));
    await tryElk(Object.assign({}, layered, { 'elk.direction': 'DOWN', 'elk.aspectRatio': aspect, 'elk.layered.wrapping.strategy': 'MULTI_EDGE' }));
    // rectpacking packs too tightly: the corridors between rooms would be
    // too narrow for the lines to each get their own track
  }
  return best;
}

/* ---------------------------------------------------------------- overview edge routing */

/* Does the segment touch the rect? Liang-Barsky clip test. */
function segRectHit(x1, y1, x2, y2, r) {
  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const p = [-dx, dx, -dy, dy];
  const q = [x1 - r.x, r.x + r.w - x1, y1 - r.y, r.y + r.h - y1];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return false;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return true;
}

/* Do two polylines share an exactly-collinear overlapping segment? */
function polylinesOverlap(p, q) {
  for (let i = 1; i < p.length; i++) {
    for (let j = 1; j < q.length; j++) {
      const a = p[i - 1], b = p[i], c = q[j - 1], d = q[j];
      const ah = Math.abs(a.y - b.y) < 0.01, bh = Math.abs(c.y - d.y) < 0.01;
      const av = Math.abs(a.x - b.x) < 0.01, bv = Math.abs(c.x - d.x) < 0.01;
      if (ah && bh && Math.abs(a.y - c.y) < 1) {
        if (Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) - Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x)) > 0.5) return true;
      } else if (av && bv && Math.abs(a.x - c.x) < 1) {
        if (Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) - Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y)) > 0.5) return true;
      }
    }
  }
  return false;
}

/* Are two orthogonal segments within d of each other? Parallel segments
   must keep their distance (each line gets its own track); perpendicular
   segments may cross freely — crossing is fine, overlapping is not. */
function segsNear(p1, p2, q1, q2, d) {
  const h1 = Math.abs(p1.y - p2.y) < 0.01;
  const h2 = Math.abs(q1.y - q2.y) < 0.01;
  if (h1 && h2) {
    if (Math.abs(p1.y - q1.y) >= d) return false;
    return Math.max(Math.min(p1.x, p2.x), Math.min(q1.x, q2.x)) <= Math.min(Math.max(p1.x, p2.x), Math.max(q1.x, q2.x)) + d;
  }
  if (!h1 && !h2) {
    if (Math.abs(p1.x - q1.x) >= d) return false;
    return Math.max(Math.min(p1.y, p2.y), Math.min(q1.y, q2.y)) <= Math.min(Math.max(p1.y, p2.y), Math.max(q1.y, q2.y)) + d;
  }
  return false;
}

/* Midpoints of the gaps between every pair of rects that are disjoint on
   the given axis. A track at such a midpoint may be free for part of its
   length (rooms further along may block it); clear() verifies each
   candidate against the real rooms, so offering more tracks is safe. */
function gapMids(rects, axis) {
  const iv = rects.map(r => (axis === 'y' ? [r.y, r.y + r.h] : [r.x, r.x + r.w]));
  const mids = [];
  for (let i = 0; i < iv.length; i++) {
    for (let j = i + 1; j < iv.length; j++) {
      const s1 = iv[i][0];
      const e1 = iv[i][1];
      const s2 = iv[j][0];
      const e2 = iv[j][1];
      let lo;
      let hi;
      if (e1 <= s2) { lo = e1; hi = s2; }
      else if (e2 <= s1) { lo = e2; hi = s1; }
      else continue;
      if (hi - lo < 16) continue;
      mids.push((lo + hi) / 2);
    }
  }
  mids.sort((a, b) => a - b);
  const out = [];
  for (const m of mids) {
    if (!out.length || m - out[out.length - 1] > 8) out.push(m);
    if (out.length >= 60) break;
  }
  return out;
}

/* Orthogonal one-bend route between two rects, edge to edge, no clearance
   checks. Used when the search budget is spent or no clear route exists.
   It never starts inside a card: anchors sit on the facing borders. */
function cheapRoute(a, b, fixedEnds) {
  const self = state.view.kind === 'all' && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
  if (self || (fixedEnds && (fixedEnds.from || fixedEnds.to))) return simpleRoute(a, b, 0.5, 0.5, fixedEnds || null);
  const ac = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
  const bc = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  const dx = bc.x - ac.x;
  const dy = bc.y - ac.y;
  if (Math.abs(dx) >= Math.abs(dy)) {
    const p0 = { x: dx > 0 ? a.x + a.w : a.x, y: ac.y };
    const p1 = { x: dx > 0 ? b.x : b.x + b.w, y: bc.y };
    const my = (p0.y + p1.y) / 2;
    return [p0, { x: p0.x, y: my }, { x: p1.x, y: my }, p1];
  }
  const p0 = { x: ac.x, y: dy > 0 ? a.y + a.h : a.y };
  const p1 = { x: bc.x, y: dy > 0 ? b.y : b.y + b.h };
  const mx = (p0.x + p1.x) / 2;
  return [p0, { x: mx, y: p0.y }, { x: mx, y: p1.y }, p1];
}

/* Routes one link between two rooms through the gaps of the packed plan:
   orthogonal candidates only, shortest clear one wins. Rooms are opaque
   paper, so a line may never cross a room, and lines keep their distance
   from walls and from each other. previous holds already routed
   polylines, so parallel links spread out instead of overlapping.
   routeDeadline bounds the search; past it the best route so far wins. */
let routeDeadline = 0;
function routeRoomLink(a, b, obstacles, previous, corrX, corrY, trackGap, ringX, ringY, bias, fixedEnds) {
  const m = 8;
  const inflate = (r, d) => ({ x: r.x - d, y: r.y - d, w: r.w + 2 * d, h: r.h + 2 * d });
  const roomChecks = obstacles.map(o => inflate(o, m)).concat([inflate(a, 5), inflate(b, 5)]);
  // boxes of the obstacle rects, computed once per call: candidate
  // segments reject against them before the exact clip test
  const roomBoxes = roomChecks.map(r => ({ r, minx: r.x, maxx: r.x + r.w, miny: r.y, maxy: r.y + r.h }));
  // bounding boxes of the already routed lines' segments and endpoints,
  // computed once per call: the candidate loops below reject against
  // them instead of recomputing boxes for every candidate
  const prevSegs = [];
  const prevEnds = [];
  for (const poly of previous) {
    prevEnds.push(poly[0], poly[poly.length - 1]);
    for (let j = 1; j < poly.length; j++) {
      const q1 = poly[j - 1];
      const q2 = poly[j];
      prevSegs.push({
        q1, q2,
        minx: Math.min(q1.x, q2.x), maxx: Math.max(q1.x, q2.x),
        miny: Math.min(q1.y, q2.y), maxy: Math.max(q1.y, q2.y),
      });
    }
  }
  // anchors sit on the walls, each with its outward normal. A route leaves
  // every anchor perpendicular to the wall (a short stub), so it never runs
  // along a wall and never starts inside a card. The stub length varies with
  // the anchor position and is capped by the free distance to the next
  // obstacle, so lines leaving the same wall do not share one exit lane.
  const freeDist = (p, n) => {
    let best = Infinity;
    for (const rc of roomChecks) {
      if (n.x === 1 && p.y > rc.y && p.y < rc.y + rc.h && rc.x >= p.x) best = Math.min(best, rc.x - p.x);
      else if (n.x === -1 && p.y > rc.y && p.y < rc.y + rc.h && rc.x + rc.w <= p.x) best = Math.min(best, p.x - rc.x - rc.w);
      else if (n.y === 1 && p.x > rc.x && p.x < rc.x + rc.w && rc.y >= p.y) best = Math.min(best, rc.y - p.y);
      else if (n.y === -1 && p.x > rc.x && p.x < rc.x + rc.w && rc.y + rc.h <= p.y) best = Math.min(best, p.y - rc.y - rc.h);
    }
    return best;
  };
  const anchors = (r, fixed) => {
    if (fixed) {
      const dist = freeDist(fixed.p, fixed.n);
      const cap = isFinite(dist) ? Math.max(12, Math.floor((dist - 16) / trackGap) * trackGap) : Infinity;
      const stub = Math.min(Math.max(12, Math.ceil(18 / trackGap) * trackGap), cap);
      return [{ p: fixed.p, n: fixed.n, t: fixed.n.x ? { x: 0, y: 1 } : { x: 1, y: 0 }, s: stub, cap, r, fixed: true }];
    }
    const out = [];
    for (const f of [0.5, 0.28, 0.72, 0.14, 0.86, 0.38, 0.62]) {
      const defs = [
        { p: { x: r.x + r.w, y: r.y + r.h * f }, n: { x: 1, y: 0 } },
        { p: { x: r.x, y: r.y + r.h * f }, n: { x: -1, y: 0 } },
        { p: { x: r.x + r.w * f, y: r.y + r.h }, n: { x: 0, y: 1 } },
        { p: { x: r.x + r.w * f, y: r.y }, n: { x: 0, y: -1 } },
      ];
      for (const d of defs) {
        const want = 14 + Math.round(f * 26);
        const dist = freeDist(d.p, d.n);
        // stub lengths sit on the track grid, so exit lanes stay exactly
        // trackGap apart; the cap keeps the stub just short of the next
        // obstacle (freeDist already measures to its inflated edge)
        const cap = isFinite(dist) ? Math.max(12, Math.floor((dist - 16) / trackGap) * trackGap) : Infinity;
        const stub = Math.min(Math.max(12, Math.ceil(want / trackGap) * trackGap), cap);
        // tangent along the wall, for the per-edge lane bias
        const t = d.n.x ? { x: 0, y: 1 } : { x: 1, y: 0 };
        out.push({ p: d.p, n: d.n, t, s: stub, cap, r });
      }
    }
    return out;
  };
  const trim = (p, q, d) => {
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    if (len < 0.01) return [p, q];
    const t = Math.min(d, len * 0.45) / len;
    return [{ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }, q];
  };
  const clear = (pts, avoidPrev) => {
    // longest segment first: most likely to hit something
    const segs = [];
    for (let i = 1; i < pts.length; i++) segs.push([pts[i - 1], pts[i], i]);
    segs.sort((s, t) => Math.hypot(t[1].x - t[0].x, t[1].y - t[0].y) - Math.hypot(s[1].x - s[0].x, s[1].y - s[0].y));
    for (const [p0, p1, i] of segs) {
      let s = p0;
      let e = p1;
      // trim only enough to clear the endpoint's own 5px inflation, so
      // stub-lane overlaps stay visible to the collision check
      if (i === 1) { const t = trim(s, e, 6); s = t[0]; e = t[1]; }
      if (i === pts.length - 1) { const t = trim(e, s, 6); e = t[0]; }
      const sMinx = Math.min(s.x, e.x);
      const sMaxx = Math.max(s.x, e.x);
      const sMiny = Math.min(s.y, e.y);
      const sMaxy = Math.max(s.y, e.y);
      for (const rb of roomBoxes) {
        if (rb.maxx < sMinx || rb.minx > sMaxx || rb.maxy < sMiny || rb.miny > sMaxy) continue;
        if (segRectHit(s.x, s.y, e.x, e.y, rb.r)) return false;
      }
      if (avoidPrev) {
        const minx = sMinx - trackGap;
        const maxx = sMaxx + trackGap;
        const miny = sMiny - trackGap;
        const maxy = sMaxy + trackGap;
        for (const ps of prevSegs) {
          // cheap bounding-box reject before the exact test
          if (ps.maxx < minx || ps.minx > maxx) continue;
          if (ps.maxy < miny || ps.miny > maxy) continue;
          // each line gets its own track, kept clear of the others
          if (segsNear(s, e, ps.q1, ps.q2, trackGap)) return false;
        }
      }
    }
    return true;
  };
  let best = null;
  let bestLen = Infinity;
  let bestScore = Infinity;
  let iterations = 0;
  // total length of exactly-collinear overlap with already routed lines
  const overlapScore = (pts) => {
    let score = 0;
    for (let i = 1; i < pts.length; i++) {
      const s1 = pts[i - 1];
      const e1 = pts[i];
      const sMinx = Math.min(s1.x, e1.x);
      const sMaxx = Math.max(s1.x, e1.x);
      const sMiny = Math.min(s1.y, e1.y);
      const sMaxy = Math.max(s1.y, e1.y);
      for (const ps of prevSegs) {
        // reject only when the boxes are further apart than the 1px
        // tolerance of the collinear test below
        if (ps.maxx < sMinx - 2 || ps.minx > sMaxx + 2 || ps.maxy < sMiny - 2 || ps.miny > sMaxy + 2) continue;
        const q1 = ps.q1;
        const q2 = ps.q2;
        const ah = Math.abs(s1.y - e1.y) < 0.01;
        const bh = Math.abs(q1.y - q2.y) < 0.01;
        const av = Math.abs(s1.x - e1.x) < 0.01;
        const bv = Math.abs(q1.x - q2.x) < 0.01;
        if (ah && bh && Math.abs(s1.y - q1.y) < 1) {
          score += Math.max(0, Math.min(sMaxx, ps.maxx) - Math.max(sMinx, ps.minx));
        } else if (av && bv && Math.abs(s1.x - q1.x) < 1) {
          score += Math.max(0, Math.min(sMaxy, ps.maxy) - Math.max(sMiny, ps.miny));
        }
      }
    }
    return score;
  };
  const endPenalty = (p) => {
    for (const q of prevEnds) {
      if (Math.hypot(p.x - q.x, p.y - q.y) < 20) return 400;
    }
    return 0;
  };
  const tryAll = (avoidPrev, scored) => {
    const pairs = [];
    for (const aa of anchors(a, fixedEnds && fixedEnds.from)) {
      for (const bb of anchors(b, fixedEnds && fixedEnds.to)) {
        const pen = endPenalty(aa.p) + endPenalty(bb.p);
        pairs.push([aa, bb, Math.hypot(aa.p.x - bb.p.x, aa.p.y - bb.p.y) + pen]);
      }
    }
    pairs.sort((p, q) => p[2] - q[2]);
    // candidates are pooled over batches of the closest anchor pairs and
    // tried shortest first: near-optimal routes at a fraction of the cost
    // of an exhaustive search, so the deadline rarely pushes an edge onto
    // the fallback
    for (let base = 0; base < pairs.length && base < 48; base += 10) {
      if ((iterations++ & 3) === 0 && performance.now() > routeDeadline) return;
      const cands = [];
      const snap = v => Math.round(v / trackGap) * trackGap;
      const offs = [-2, -1, 0, 1, 2].map(k => k * trackGap);
      // shift each anchor along its wall by the lane bias, so edges that
      // share an endpoint leave and arrive at different points
      const shifted = (an) => {
        if (an.fixed) return an.p;
        const px = an.p.x + an.t.x * bias;
        const py = an.p.y + an.t.y * bias;
        const r = an.r;
        return {
          x: an.t.x ? Math.min(Math.max(px, r.x + 6), r.x + r.w - 6) : px,
          y: an.t.y ? Math.min(Math.max(py, r.y + 6), r.y + r.h - 6) : py,
        };
      };
      for (const [aa, bb] of pairs.slice(base, base + 10)) {
        const pa = shifted(aa);
        const pb = shifted(bb);
        const sa = aa.fixed ? aa.s : Math.min(aa.s + bias, aa.cap);
        const sb = bb.fixed ? bb.s : Math.min(bb.s + bias, bb.cap);
        const e1 = { x: pa.x + aa.n.x * sa, y: pa.y + aa.n.y * sa };
        const e2 = { x: pb.x + bb.n.x * sb, y: pb.y + bb.n.y * sb };
        const lo = Math.min(e1.x, e2.x) - 60;
        const hi = Math.max(e1.x, e2.x) + 60;
        const loY = Math.min(e1.y, e2.y) - 60;
        const hiY = Math.max(e1.y, e2.y) + 60;
        const midX = (e1.x + e2.x) / 2;
        const midY = (e1.y + e2.y) / 2;
        // only the tracks nearest the straight line are worth trying
        const xs = corrX.filter(cx => cx >= lo && cx <= hi)
          .sort((p, q) => Math.abs(p - midX) - Math.abs(q - midX)).slice(0, 6)
          .concat(ringX || []);
        const ys = corrY.filter(cy => cy >= loY && cy <= hiY)
          .sort((p, q) => Math.abs(p - midY) - Math.abs(q - midY)).slice(0, 6)
          .concat(ringY || []);
        cands.push([pa, e1, { x: e2.x, y: e1.y }, e2, pb]);
        cands.push([pa, e1, { x: e1.x, y: e2.y }, e2, pb]);
        if (e1.x === e2.x || e1.y === e2.y) cands.push([pa, e1, e2, pb]);
        const innerX = xs.slice(0, xs.length - (ringX || []).length);
        const innerY = ys.slice(0, ys.length - (ringY || []).length);
        for (const cx of innerX) {
          const bx = snap(cx) + bias;
          for (const off of offs) {
            const x = bx + off;
            cands.push([pa, e1, { x, y: e1.y }, { x, y: e2.y }, e2, pb]);
            // approach lanes beside the anchor's own exit lane
            for (const j of [-1, 1]) {
              const jy = e2.y + j * trackGap;
              cands.push([pa, e1, { x, y: e1.y }, { x, y: jy }, { x: e2.x, y: jy }, e2, pb]);
            }
          }
        }
        for (const cy of innerY) {
          const by = snap(cy) + bias;
          for (const off of offs) {
            const y = by + off;
            cands.push([pa, e1, { x: e1.x, y }, { x: e2.x, y }, e2, pb]);
            for (const j of [-1, 1]) {
              const jx = e2.x + j * trackGap;
              cands.push([pa, e1, { x: e1.x, y }, { x: jx, y }, { x: jx, y: e2.y }, e2, pb]);
            }
          }
        }
        for (const cx of (ringX || [])) {
          cands.push([pa, e1, { x: cx, y: e1.y }, { x: cx, y: e2.y }, e2, pb]);
        }
        for (const cy of (ringY || [])) {
          cands.push([pa, e1, { x: e1.x, y: cy }, { x: e2.x, y: cy }, e2, pb]);
        }
      }
      cands.sort((p, q) => polylineLength(p) - polylineLength(q));
      let ci = 0;
      for (const pts of cands) {
        // the deadline is checked inside the loop too: one batch of
        // candidates must never run past the router's budget
        if ((ci++ & 31) === 0 && performance.now() > routeDeadline) return;
        if (!clear(pts, avoidPrev)) continue;
        if (!scored) {
          best = pts;
          bestLen = polylineLength(pts);
          return;
        }
        // fallback pass: no clear route exists, so keep the candidate with
        // the least overlap instead of ignoring the other lines entirely
        const sc = overlapScore(pts);
        const len = polylineLength(pts);
        if (sc < bestScore || (sc === bestScore && len < bestLen)) {
          bestScore = sc;
          best = pts;
          bestLen = len;
        }
      }
    }
  };
  tryAll(true, false);
  if (!best && previous.length) {
    bestLen = Infinity;
    bestScore = Infinity;
    tryAll(false, true);
  }
  if (best) return best;
  return cheapRoute(a, b, fixedEnds);
}

/* Fills in edge sections for layouts that place nodes but do not route
   edges (the packers). Cards and rooms are obstacles, except the rooms
   the endpoints sit in, which the line leaves through a doorway. */
function routeAllEdges(spec, positions, laidEdges) {
  const rects = new Map();
  for (const c of spec.cards) {
    const p = positions.get(c.key);
    if (p) rects.set(c.key, { x: p.x, y: p.y, w: p.w, h: p.h });
  }
  for (const room of spec.rooms) {
    const p = positions.get(room.key);
    if (p) rects.set(room.key, { x: p.x, y: p.y, w: p.w, h: p.h });
  }
  // room titles are obstacles too: a line never runs through a title
  for (const room of spec.rooms) {
    const p = positions.get(room.key);
    if (p) rects.set('title:' + room.key, { x: p.x + 8, y: p.y + 4, w: Math.min(p.w - 16, 360), h: 48 });
  }
  const keyRoom = new Map();
  for (const room of spec.rooms) for (const c of room.children) keyRoom.set(c.key, room.key);
  const allRects = Array.from(rects.values());
  const corrX = gapMids(allRects, 'x');
  const corrY = gapMids(allRects, 'y');
  // spreading parallel lines is quadratic; skip it on hairball plans and
  // cap the total routing time so a layout always finishes quickly.
  // The cap is per view and the deadline is enforced inside the router
  // too, so no loop here can run past it.
  const spread = spec.edges.length <= 80;
  const budgetMs = state.view.kind === 'overview' ? 500 : state.view.kind === 'area' ? 450 : 300;
  // the overview gives every line its own track 10px from the others;
  // card views are denser, so tracks may sit closer there (the check
  // still requires zero exactly-overlapping segments)
  const trackGap = state.view.kind === 'overview' ? 10
    : (state.view.kind === 'all' || state.view.kind === 'recent') ? 3 : 4;
  // ring lanes around the whole plan: always-free escape routes for dense
  // card views, inside the margin the layouts leave
  const ringX = [];
  const ringY = [];
  if (state.view.kind !== 'overview' && allRects.length) {
    const minX = Math.min.apply(null, allRects.map(r => r.x));
    const maxX = Math.max.apply(null, allRects.map(r => r.x + r.w));
    const minY = Math.min.apply(null, allRects.map(r => r.y));
    const maxY = Math.max.apply(null, allRects.map(r => r.y + r.h));
    for (let k = 1; k <= 3; k++) {
      ringX.push(minX - k * trackGap, maxX + k * trackGap);
      ringY.push(minY - k * trackGap, maxY + k * trackGap);
    }
  }
  const t0 = performance.now();
  routeDeadline = t0 + budgetMs;
  const routed = [];
  // edges that share an endpoint get different lane biases, so lines
  // leaving the same card do not funnel through one exit lane
  const seenEnds = new Map();
  let edgeIdx = 0;
  for (const e of spec.edges) {
    if (laidEdges.has(e.key)) continue;
    const a = rects.get(e.fromKey);
    const b = rects.get(e.toKey);
    if (!a || !b) continue;
    const n1 = seenEnds.get(e.fromKey) || 0;
    const n2 = seenEnds.get(e.toKey) || 0;
    seenEnds.set(e.fromKey, n1 + 1);
    seenEnds.set(e.toKey, n2 + 1);
    // consecutive edges always get different biases, so lines sharing an
    // endpoint leave through different lanes
    const bias = ((edgeIdx++ % 4) + (n1 + n2) % 2) * trackGap * 2;
    let pts;
    if (performance.now() - t0 > budgetMs) {
      pts = cheapRoute(a, b);
    } else {
      const endRooms = new Set([keyRoom.get(e.fromKey), keyRoom.get(e.toKey)].filter(Boolean));
      const obstacles = [];
      for (const [k, r] of rects) {
        if (k === e.fromKey || k === e.toKey || endRooms.has(k)) continue;
        obstacles.push(r);
      }
      pts = routeRoomLink(a, b, obstacles, spread ? routed : [], corrX, corrY, trackGap, ringX, ringY, bias);
    }
    routed.push(pts);
    laidEdges.set(e.key, [{
      startPoint: pts[0],
      bendPoints: pts.slice(1, -1),
      endPoint: pts[pts.length - 1],
    }]);
  }

  // repair pass: re-route the edges that still overlap an earlier line,
  // with a different lane bias, avoiding all the other lines. Bounded:
  // skipped on hairball plans, at most two passes, and every loop stops
  // at the routing deadline.
  if (laidEdges.size <= 40) {
    for (let pass = 0; pass < 2; pass++) {
      if (performance.now() > routeDeadline) break;
      const ptsOf = new Map();
      for (const [key, sections] of laidEdges) ptsOf.set(key, sectionsToPoints(sections));
      const keys = Array.from(ptsOf.keys());
      const bad = new Set();
      for (let i = 0; i < keys.length; i++) {
        if ((i & 7) === 0 && performance.now() > routeDeadline) break;
        for (let j = i + 1; j < keys.length; j++) {
          if (polylinesOverlap(ptsOf.get(keys[i]), ptsOf.get(keys[j]))) bad.add(keys[j]);
        }
      }
      if (!bad.size) break;
      for (const key of bad) {
        const e = spec.edges.find(x => x.key === key);
        if (!e) continue;
        const a = rects.get(e.fromKey);
        const b = rects.get(e.toKey);
        if (!a || !b) continue;
        let pts;
        if (performance.now() > routeDeadline) {
          pts = cheapRoute(a, b);
        } else {
          const endRooms = new Set([keyRoom.get(e.fromKey), keyRoom.get(e.toKey)].filter(Boolean));
          const obstacles = [];
          for (const [k, r] of rects) {
            if (k === e.fromKey || k === e.toKey || endRooms.has(k)) continue;
            obstacles.push(r);
          }
          const others = keys.filter(k => k !== key).map(k => ptsOf.get(k));
          const n1 = seenEnds.get(e.fromKey) || 0;
          const n2 = seenEnds.get(e.toKey) || 0;
          const bias2 = (((n1 + n2) % 4) + 2 + pass) * trackGap * 2;
          // the repair pass may pack lanes tighter: the check only counts
          // exactly-collinear overlap, and dense views need the extra lanes
          const repairGap = Math.max(2, Math.round(trackGap / 2));
          pts = routeRoomLink(a, b, obstacles, others, corrX, corrY, repairGap, ringX, ringY, bias2);
        }
        laidEdges.set(key, [{
          startPoint: pts[0],
          bendPoints: pts.slice(1, -1),
          endPoint: pts[pts.length - 1],
        }]);
        ptsOf.set(key, pts);
      }
    }
  }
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
  if (state.view.kind === 'all') {
    baseRoutes(spec, positions, edges);
  } else {
    for (const e of spec.edges) {
      const a = positions.get(e.fromKey);
      const b = positions.get(e.toKey);
      if (!a || !b) continue;
      edges.set(e.key, [{ startPoint: { x: a.x + a.w, y: a.y + a.h / 2 }, endPoint: { x: b.x, y: b.y + b.h / 2 }, bendPoints: [] }]);
    }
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

function overlapArea(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/* Accurate text width for label placement, cached. Falls back to an
   estimate when canvas measurement is unavailable. */
const LABEL_FONT = '12px "Instrument Sans", system-ui, sans-serif';
let measureCtx = null;
const textWidthCache = new Map();
function textWidth(text, font) {
  const key = font + '|' + text;
  const hit = textWidthCache.get(key);
  if (hit != null) return hit;
  let w = text.length * 6.4 + 10;
  try {
    if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
    if (measureCtx) {
      measureCtx.font = font;
      w = measureCtx.measureText(text).width + 10;
    }
  } catch (e) { /* keep the estimate */ }
  if (textWidthCache.size > 500) textWidthCache.clear();
  textWidthCache.set(key, w);
  return w;
}

/* Bounding box of a polyline, for cheap rejects before segment tests. */
function polyBox(poly) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/* Picks a label spot along the polyline that does not sit on a card,
   another label or another line. Returns {x, y, anchor} for the SVG text. */
function placeLabel(pts, text, cardRects, placed, lines) {
  const w = Math.min(220, textWidth(text, LABEL_FONT));
  const h = 16;
  const lineBoxes = lines ? lines.map(p => ({ poly: p, box: polyBox(p) })) : null;
  const hitsLine = (box) => {
    if (!lineBoxes) return false;
    const b = { x: box.x - 2, y: box.y - 2, w: box.w + 4, h: box.h + 4 };
    for (const lb of lineBoxes) {
      const bb = lb.box;
      if (bb.x > b.x + b.w || bb.x + bb.w < b.x || bb.y > b.y + b.h || bb.y + bb.h < b.y) continue;
      const poly = lb.poly;
      for (let i = 1; i < poly.length; i++) {
        if (segRectHit(poly[i - 1].x, poly[i - 1].y, poly[i].x, poly[i].y, b)) return true;
      }
    }
    return false;
  };
  const fractions = [0.5, 0.38, 0.62, 0.28, 0.72, 0.18, 0.82, 0.45, 0.55, 0.33, 0.67, 0.12, 0.88];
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
    if (hitsLine(c)) continue;
    placed.push(c);
    return { x: c.tx, y: c.ty, anchor: c.anchor };
  }
  // nowhere clean: take the middle and stack below any label already there
  const p = pointAtFraction(pts, 0.5);
  const box = { x: p.x - w / 2, y: p.y - h - 5, w, h, tx: p.x, ty: p.y - 7, anchor: 'middle' };
  let guard = 0;
  while ((placed.some(r => boxesOverlap(box, r)) || hitsLine(box)) && guard < 4) {
    box.y += h + 3;
    box.ty += h + 3;
    guard++;
  }
  placed.push(box);
  return { x: box.tx, y: box.ty, anchor: box.anchor };
}

/* Picks a spot ON the polyline for a count label that sits on the line
   itself, on a paper background. Avoids cards, rooms, other labels and
   other lines; if no spot is fully clear, takes the one with the least
   overlap. */
function placeOnLine(pts, text, avoid, placed, lines) {
  const w = textWidth(text, LABEL_FONT);
  const h = 17;
  const lineBoxes = lines ? lines.map(p => ({ poly: p, box: polyBox(p) })) : null;
  const hitsLine = (box) => {
    if (!lineBoxes) return false;
    const b = { x: box.x - 2, y: box.y - 2, w: box.w + 4, h: box.h + 4 };
    for (const lb of lineBoxes) {
      const bb = lb.box;
      if (bb.x > b.x + b.w || bb.x + bb.w < b.x || bb.y > b.y + b.h || bb.y + bb.h < b.y) continue;
      const poly = lb.poly;
      for (let i = 1; i < poly.length; i++) {
        if (segRectHit(poly[i - 1].x, poly[i - 1].y, poly[i].x, poly[i].y, b)) return true;
      }
    }
    return false;
  };
  const fractions = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.12, 0.88, 0.25, 0.75, 0.35, 0.65, 0.15, 0.85];
  for (let i = 1; i < 50; i++) fractions.push(i / 50);
  let fallback = null;
  let fallbackScore = Infinity;
  for (const f of fractions) {
    const p = pointAtFraction(pts, f);
    const box = { x: p.x - w / 2, y: p.y - h / 2, w, h };
    let score = 0;
    for (const r of avoid) score += overlapArea(box, r);
    for (const r of placed) score += 2 * overlapArea(box, r);
    if (hitsLine(box)) score += 10000;
    if (score === 0) {
      placed.push(box);
      return { x: p.x, y: p.y, w, h };
    }
    if (score < fallbackScore) {
      fallbackScore = score;
      fallback = { x: p.x, y: p.y, w, h, box };
    }
  }
  if (fallback) {
    placed.push(fallback.box);
    return fallback;
  }
  const p = pointAtFraction(pts, 0.5);
  const box = { x: p.x - w / 2, y: p.y - h / 2, w, h };
  placed.push(box);
  return { x: p.x, y: p.y, w, h };
}

/* Crow's feet and bars at both ends of a relation line. */
function addEndMarks(g, rel, pts) {
  if (!rel || pts.length < 2) return;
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

function decorateEdgeSemantics(node, e) {
  node.setAttribute('data-edge', e.key);
  if (state.view.kind !== 'all') return;
  if (e.rel) node.setAttribute('data-relation-id', e.relationId || e.rel.id || '');
  if (e.fromColumn != null) node.setAttribute('data-from-column', String(e.fromColumn));
  if (e.toColumn != null) node.setAttribute('data-to-column', String(e.toColumn));
  const anchors = e.schemaAnchors;
  node.setAttribute('data-from-anchor', anchors && anchors.from ? 'column' : 'card');
  node.setAttribute('data-to-anchor', anchors && anchors.to ? 'column' : 'card');
}

function decorateEdgeGroup(g, e) {
  decorateEdgeSemantics(g, e);
  if (state.view.kind !== 'all' || !e.rel) return;
  if (e.rel.kind === 'reads') g.classList.add('reads');
  else if (e.rel.inferred) g.classList.add('inferred');
  else g.classList.add('declared');
}

function drawEdges(spec, laidEdges, positions) {
  clear(edgesSvg);
  // the All tables line groups belong to that view only
  selGroup = null;
  baseGroup = null;
  allGeom = null;
  lastFocusKey = '';
  const L = state.layout;
  edgesSvg.setAttribute('width', L.w);
  edgesSvg.setAttribute('height', L.h);
  const gEdges = svgEl('g');
  const gRooms = svgEl('g');
  edgeEls = new Map();
  edgeData = new Map();
  outlineRects = [];

  // every routed polyline, so a label can avoid the other lines
  const allPoints = new Map();
  for (const e of spec.edges) {
    const sections = laidEdges.get(e.key);
    if (!sections) continue;
    const pts = sectionsToPoints(sections);
    if (pts.length >= 2) allPoints.set(e.key, pts);
  }

  // rectangles labels must not sit on: cards, and thin strips along room
  // borders so a label is never cut by the doorway gaps in the outline
  const cardRects = [];
  for (const c of spec.cards) {
    const p = positions.get(c.key);
    if (p) cardRects.push({ x: p.x - 6, y: p.y - 6, w: p.w + 12, h: p.h + 12 });
  }
  const roomRects = [];
  const roomStrips = [];
  for (const room of spec.rooms) {
    const p = positions.get(room.key);
    if (!p) continue;
    roomRects.push({ x: p.x - 10, y: p.y - 10, w: p.w + 20, h: p.h + 20 });
    const t = 12;
    roomStrips.push({ x: p.x, y: p.y, w: p.w, h: t });
    roomStrips.push({ x: p.x, y: p.y + p.h - t, w: p.w, h: t });
    roomStrips.push({ x: p.x, y: p.y, w: t, h: p.h });
    roomStrips.push({ x: p.x + p.w - t, y: p.y, w: t, h: p.h });
  }
  const placedLabels = [];

  for (const e of spec.edges) {
    const pts = allPoints.get(e.key);
    if (!pts) continue;
    const others = [];
    for (const [k, poly] of allPoints) if (k !== e.key) others.push(poly);
    const g = svgEl('g', { class: 'edge ' + (e.cls || '') + (e.quiet ? ' quiet' : '') });
    decorateEdgeGroup(g, e);
    const d = pointsToPath(pts);
    g.appendChild(svgEl('path', { class: 'edge-hit', d }));
    g.appendChild(svgEl('path', { class: 'edge-line', d }));
    const rel = e.rel;
    addEndMarks(g, rel, pts);
    const avoid = e.avoidRooms ? cardRects.concat(roomStrips, roomRects) : cardRects.concat(roomStrips);
    if (e.alwaysLabel && e.label) {
      // one small label sitting on the line, on a paper background
      const spot = placeOnLine(pts, e.label, avoid, placedLabels, others);
      g.appendChild(svgEl('rect', { class: 'edge-count-bg', x: spot.x - spot.w / 2, y: spot.y - spot.h / 2, width: spot.w, height: spot.h, rx: 3 }));
      const text = svgEl('text', { class: 'edge-count-label', x: spot.x, y: spot.y, 'text-anchor': 'middle', 'dominant-baseline': 'central' });
      text.textContent = e.label;
      g.appendChild(text);
      if (e.title) {
        const t = svgEl('title');
        t.textContent = e.title;
        g.appendChild(t);
      }
    } else if (e.label) {
      const lp = placeLabel(pts, e.label, avoid, placedLabels, others);
      const text = svgEl('text', { class: 'edge-label', x: lp.x, y: lp.y, 'text-anchor': lp.anchor });
      text.textContent = e.label;
      g.appendChild(text);
    }
    if (e.alwaysLabel) g.classList.add('show');
    gEdges.appendChild(g);
    edgeEls.set(e.key, g);
    edgeData.set(e.key, e);
  }

  // room outlines are registered so applyTransform can snap them to the
  // pixel: 1.5px at every zoom, never blurry or double
  const addOutline = (cls, p) => {
    const r = svgEl('rect', { class: cls, x: p.x, y: p.y, width: p.w, height: p.h });
    gRooms.appendChild(r);
    outlineRects.push({ el: r, x: p.x, y: p.y, w: p.w, h: p.h });
  };
  for (const room of spec.rooms) {
    const p = positions.get(room.key);
    if (!p) continue;
    addOutline('room-erase', p);
    addOutline('room-outline' + (room.muted ? ' muted' : ''), p);
  }
  // overview rooms are HTML cards; their paper fill and ink outline are
  // drawn here so the outline stays crisp at every zoom
  for (const c of spec.cards) {
    if (!c.oroom) continue;
    const p = positions.get(c.key);
    if (!p) continue;
    addOutline('room-fill', p);
    addOutline('room-erase', p);
    addOutline('room-outline', p);
  }
  edgesSvg.appendChild(gEdges);
  edgesSvg.appendChild(gRooms);
  snapOutlines();
}

/* ---------------------------------------------------------------- all tables edges */

/* The All tables view uses a calm, fast line design instead of routing
   every line with the search router:
   - nothing selected: every relation is a simple three-segment route,
     drawn once, thin, at 30% opacity, in a group UNDER an opaque paper
     fill of the rooms, so the faint lines only show in the corridors
     between rooms; no labels, and no crow's feet in the compact form;
   - a table selected or hovered (after 150 ms): only its own lines are
     routed around the cards, in full ink with their end marks, in a
     group above the fill; every other line keeps its base route and
     fades to 10%.
   The router gets a hard 60 ms budget for the whole batch; past it the
   remaining lines keep their simple route. Every loop here is bounded. */
let baseGroup = null;
let selGroup = null;
let basePts = new Map();
let edgeMode = new Map();
let allGeom = null;
let lastFocusKey = '';
let hoverTimer = null;

/* Remove duplicates and collinear points between their neighbours, but keep
   the backtracking points that make a self-reference loop visible. */
function cleanRoutePoints(pts) {
  const out = [];
  for (const p of pts) {
    const prev = out[out.length - 1];
    if (!prev || Math.abs(prev.x - p.x) > 0.01 || Math.abs(prev.y - p.y) > 0.01) out.push(p);
  }
  for (let i = 1; i < out.length - 1;) {
    const a = out[i - 1];
    const b = out[i];
    const c = out[i + 1];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    const dot = (a.x - b.x) * (c.x - b.x) + (a.y - b.y) * (c.y - b.y);
    if (Math.abs(cross) < 0.01 && dot <= 0) out.splice(i, 1);
    else i++;
  }
  return out;
}

function connectSchemaAnchors(p0, n0, p1, n1) {
  const stub = 12;
  const s = { x: p0.x + n0.x * stub, y: p0.y + n0.y * stub };
  const e = { x: p1.x + n1.x * stub, y: p1.y + n1.y * stub };
  const candidates = [
    cleanRoutePoints([p0, s, { x: e.x, y: s.y }, e, p1]),
    cleanRoutePoints([p0, s, { x: s.x, y: e.y }, e, p1]),
  ];
  return polylineLength(candidates[0]) <= polylineLength(candidates[1]) ? candidates[0] : candidates[1];
}

function selfSchemaRoute(a, fa, fb, fixedEnds) {
  const fixedFrom = fixedEnds && fixedEnds.from;
  const fixedTo = fixedEnds && fixedEnds.to;
  const p0 = fixedFrom ? fixedFrom.p : { x: a.x + a.w, y: a.y + a.h * fa };
  const p1 = fixedTo ? fixedTo.p : { x: a.x + a.w, y: a.y + a.h * fb };
  const n0 = fixedFrom ? fixedFrom.n : { x: 1, y: 0 };
  const n1 = fixedTo ? fixedTo.n : { x: 1, y: 0 };
  if (n0.y || n1.y) return connectSchemaAnchors(p0, n0, p1, n1);
  const s0 = { x: p0.x + n0.x * 12, y: p0.y };
  const s1 = { x: p1.x + n1.x * 12, y: p1.y };
  const dir = n0.x < 0 || n1.x < 0 ? -1 : 1;
  const laneX = dir > 0 ? Math.max(s0.x, s1.x) + 12 : Math.min(s0.x, s1.x) - 12;
  return cleanRoutePoints([p0, s0, { x: laneX, y: s0.y }, { x: laneX, y: s1.y }, s1, p1]);
}

/* Optional fixed endpoints extend the existing cheap route. Without them,
   the original card-fraction behavior is unchanged. */
function simpleRoute(a, b, fa, fb, fixedEnds) {
  const self = a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
  if (self) return selfSchemaRoute(a, fa, fb, fixedEnds);
  if (!fixedEnds || (!fixedEnds.from && !fixedEnds.to)) return simpleCardRoute(a, b, fa, fb);
  const base = simpleCardRoute(a, b, fa, fb);
  const last = base.length - 1;
  const p0 = fixedEnds.from ? fixedEnds.from.p : base[0];
  const p1 = fixedEnds.to ? fixedEnds.to.p : base[last];
  const n0 = fixedEnds.from ? fixedEnds.from.n : unit(base[0], base[1] || base[0]);
  const n1 = fixedEnds.to ? fixedEnds.to.n : unit(base[last], base[last - 1] || base[last]);
  return connectSchemaAnchors(p0, n0, p1, n1);
}

function simpleCardRoute(a, b, fa, fb) {
  const ac = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
  const bc = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  const dx = bc.x - ac.x;
  const dy = bc.y - ac.y;
  const stub = 12;
  if (Math.abs(dx) >= Math.abs(dy)) {
    const dir = dx >= 0 ? 1 : -1;
    const ay = a.y + a.h * fa;
    const by = b.y + b.h * fb;
    const e0 = { x: dir > 0 ? a.x + a.w : a.x, y: ay };
    const f0 = { x: dir > 0 ? b.x : b.x + b.w, y: by };
    if (Math.abs(ay - by) < 0.01) return [e0, f0];
    const e1 = { x: e0.x + dir * stub, y: ay };
    const f1 = { x: f0.x - dir * stub, y: by };
    const mx = (e1.x + f1.x) / 2;
    return [e0, e1, { x: mx, y: ay }, { x: mx, y: by }, f1, f0];
  }
  const dir = dy >= 0 ? 1 : -1;
  const ax = a.x + a.w * fa;
  const bx = b.x + b.w * fb;
  const e0 = { x: ax, y: dir > 0 ? a.y + a.h : a.y };
  const f0 = { x: bx, y: dir > 0 ? b.y : b.y + b.h };
  if (Math.abs(ax - bx) < 0.01) return [e0, f0];
  const e1 = { x: ax, y: e0.y + dir * stub };
  const f1 = { x: bx, y: f0.y - dir * stub };
  const my = (e1.y + f1.y) / 2;
  return [e0, e1, { x: ax, y: my }, { x: bx, y: my }, f1, f0];
}

/* Each end falls back independently. Routing uses the card boundary, while
   endpoint retains the visible row centre for the final SVG path. */
function schemaEdgeAnchors(e, spec, positions, cardByKey) {
  if (state.view.kind !== 'all' || state.compact || !e.rel || e.rel.inferred || e.rel.kind === 'reads') return null;
  if (e.fromColumn == null && e.toColumn == null) return null;
  const cards = cardByKey || new Map(spec.cards.map(c => [c.key, c]));
  const anchor = (key, tableId, column, otherKey, isFrom) => {
    if (column == null) return null;
    const t = byId.get(tableId);
    const c = cards.get(key);
    const p = positions.get(key);
    if (!t || t.external || !c || !p) return null;
    const rows = schemaColumnRows.get(c.el);
    const row = rows && rows.get(schemaColumnKey(column));
    if (!row || !row.offsetHeight || !row.offsetWidth) return null;
    const other = positions.get(otherKey);
    let dir = isFrom ? 1 : -1;
    if (key === otherKey) dir = 1;
    else if (other) {
      const dx = other.x + other.w / 2 - (p.x + p.w / 2);
      const dy = other.y + other.h / 2 - (p.y + p.h / 2);
      if (Math.abs(dx) >= Math.abs(dy)) dir = dx >= 0 ? 1 : -1;
      else dir = 1;
    }
    const rowRect = row.getBoundingClientRect();
    const cardRect = c.el.getBoundingClientRect();
    let endpoint;
    if (rowRect.width && rowRect.height && cardRect.width && cardRect.height) {
      // Both rects share the layer transform, so these ratios cancel it and
      // retain sub-pixel row centres instead of rounded offsetTop values.
      const sx = p.w / cardRect.width;
      const sy = p.h / cardRect.height;
      endpoint = {
        x: p.x + (rowRect.left - cardRect.left) * sx + rowRect.width * sx / 2,
        y: p.y + (rowRect.top - cardRect.top) * sy + rowRect.height * sy / 2,
      };
    } else {
      endpoint = {
        x: p.x + c.el.clientLeft + row.offsetLeft + row.offsetWidth / 2,
        y: p.y + c.el.clientTop + row.offsetTop + row.offsetHeight / 2,
      };
    }
    endpoint.y = clamp(endpoint.y, p.y + 1, p.y + p.h - 1);
    const rect = { x: p.x, y: p.y, w: p.w, h: p.h };
    return {
      p: { x: dir > 0 ? p.x + p.w : p.x, y: endpoint.y },
      endpoint,
      n: { x: dir, y: 0 },
      r: rect,
      fixed: true,
    };
  };
  const from = anchor(e.fromKey, e.from, e.fromColumn, e.toKey, true);
  const to = anchor(e.toKey, e.to, e.toColumn, e.fromKey, false);
  return from || to ? { from, to } : null;
}

/* Put the SVG endpoints at the visible row centres. The boundary points stay
   in the path, so the portion inside an opaque card is hidden, not rerouted. */
function finishSchemaRoute(e, pts) {
  const anchors = e.schemaAnchors;
  if (!anchors || pts.length < 2) return pts;
  const out = pts.slice();
  const same = (a, b) => Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01;
  if (anchors.from && anchors.from.endpoint && !same(out[0], anchors.from.endpoint)) out.unshift(anchors.from.endpoint);
  if (anchors.to && anchors.to.endpoint && !same(out[out.length - 1], anchors.to.endpoint)) out.push(anchors.to.endpoint);
  return out;
}

function schemaMarkerPoints(e, pts) {
  const anchors = e.schemaAnchors;
  if (!anchors || pts.length < 2) return pts;
  const out = pts.slice();
  if (anchors.from) out[0] = anchors.from.p;
  if (anchors.to) out[out.length - 1] = anchors.to.p;
  return out;
}

/* Fills in simple routes for every edge that has none yet. Linear in
   the number of edges; anchors spread per card so lines leaving the
   same card do not sit on top of each other. */
function baseRoutes(spec, positions, laidEdges) {
  const FRACS = [0.5, 0.32, 0.68, 0.18, 0.82, 0.41, 0.59, 0.26, 0.74];
  const endCount = new Map();
  const cardByKey = new Map(spec.cards.map(c => [c.key, c]));
  for (const e of spec.edges) {
    if (laidEdges.has(e.key)) continue;
    const a = positions.get(e.fromKey);
    const b = positions.get(e.toKey);
    if (!a || !b) continue;
    const self = e.fromKey === e.toKey;
    const na = endCount.get(e.fromKey) || 0;
    const nb = self ? na + 1 : (endCount.get(e.toKey) || 0);
    endCount.set(e.fromKey, na + 1);
    endCount.set(e.toKey, self ? na + 2 : nb + 1);
    const fixedEnds = schemaEdgeAnchors(e, spec, positions, cardByKey);
    e.schemaAnchors = fixedEnds;
    const pts = finishSchemaRoute(e, simpleRoute(a, b, FRACS[na % FRACS.length], FRACS[nb % FRACS.length], fixedEnds));
    laidEdges.set(e.key, [{
      startPoint: pts[0],
      bendPoints: pts.slice(1, -1),
      endPoint: pts[pts.length - 1],
    }]);
  }
  return laidEdges;
}

/* Rebuilds one edge group's contents for a route and a mode ('base' or
   'sel'). Base edges carry no label; selected edges carry their label
   (except in the compact form) and their end marks always. */
function paintEdge(g, e, pts, mode, placedLabels) {
  clear(g);
  const d = pointsToPath(pts);
  g.appendChild(svgEl('path', { class: 'edge-hit', d }));
  const line = svgEl('path', { class: 'edge-line', d });
  decorateEdgeSemantics(line, e);
  g.appendChild(line);
  if (mode === 'sel' || !state.compact) addEndMarks(g, e.rel, schemaMarkerPoints(e, pts));
  if (mode === 'sel' && e.label && !state.compact && allGeom) {
    const lp = placeLabel(pts, e.label, allGeom.labelRects, placedLabels || [], null);
    const text = svgEl('text', { class: 'edge-label', x: lp.x, y: lp.y, 'text-anchor': lp.anchor });
    text.textContent = e.label;
    g.appendChild(text);
  }
  let tip = e.title || '';
  if (e.rel) {
    const from = byId.get(e.from);
    const to = byId.get(e.to);
    const fromName = (from ? realName(from) : e.from) + (e.fromColumn ? '.' + e.fromColumn : '');
    const toName = (to ? realName(to) : e.to) + (e.toColumn ? '.' + e.toColumn : '');
    tip = (e.label ? e.label + ': ' : '') + fromName + ' → ' + toName;
    if (e.compositeCount > 1) tip += ' · FK column ' + (e.compositeIndex + 1) + ' of ' + e.compositeCount;
  }
  if (tip) {
    const t = svgEl('title');
    t.textContent = tip;
    g.appendChild(t);
  }
}

/* Draws the All tables view edges: base group, opaque room fills, room
   outlines, then the (initially empty) selection group on top. Also
   computes once the geometry the selection router and labels need. */
function drawAllViewEdges(spec, laidEdges, positions) {
  clear(edgesSvg);
  const L = state.layout;
  edgesSvg.setAttribute('width', L.w);
  edgesSvg.setAttribute('height', L.h);
  edgeEls = new Map();
  edgeData = new Map();
  basePts = new Map();
  edgeMode = new Map();
  outlineRects = [];
  lastFocusKey = '';

  baseGroup = svgEl('g', { class: 'edges-base' });
  const gFill = svgEl('g', { class: 'edges-fill' });
  const gOutline = svgEl('g', { class: 'edges-outline' });
  selGroup = svgEl('g', { class: 'edges-sel' });

  const cardRectsRaw = new Map();
  const labelRects = [];
  for (const c of spec.cards) {
    const p = positions.get(c.key);
    if (!p) continue;
    cardRectsRaw.set(c.key, { x: p.x, y: p.y, w: p.w, h: p.h });
    labelRects.push({ x: p.x - 6, y: p.y - 6, w: p.w + 12, h: p.h + 12 });
  }
  const roomRects = new Map();
  const titleRects = [];
  for (const room of spec.rooms) {
    const p = positions.get(room.key);
    if (!p) continue;
    roomRects.set(room.key, { x: p.x, y: p.y, w: p.w, h: p.h });
    titleRects.push({ x: p.x + 8, y: p.y + 4, w: Math.min(p.w - 16, 360), h: 48 });
    // the opaque fill hides the faint base lines inside the room; the
    // selected table's lines are drawn in the group above it
    gFill.appendChild(svgEl('rect', { class: 'room-fill', x: p.x, y: p.y, width: p.w, height: p.h }));
    gOutline.appendChild(svgEl('rect', { class: 'room-erase', x: p.x, y: p.y, width: p.w, height: p.h }));
    const outline = svgEl('rect', { class: 'room-outline' + (room.muted ? ' muted' : ''), x: p.x, y: p.y, width: p.w, height: p.h });
    gOutline.appendChild(outline);
    outlineRects.push({ el: outline, x: p.x, y: p.y, w: p.w, h: p.h });
  }
  const keyRoom = new Map();
  for (const room of spec.rooms) for (const c of room.children) keyRoom.set(c.key, room.key);
  const allRects = Array.from(cardRectsRaw.values()).concat(Array.from(roomRects.values()));
  const corrX = gapMids(allRects, 'x');
  const corrY = gapMids(allRects, 'y');
  const ringX = [];
  const ringY = [];
  if (allRects.length) {
    const minX = Math.min.apply(null, allRects.map(r => r.x));
    const maxX = Math.max.apply(null, allRects.map(r => r.x + r.w));
    const minY = Math.min.apply(null, allRects.map(r => r.y));
    const maxY = Math.max.apply(null, allRects.map(r => r.y + r.h));
    for (let k = 1; k <= 3; k++) {
      ringX.push(minX - k * 8, maxX + k * 8);
      ringY.push(minY - k * 8, maxY + k * 8);
    }
  }
  allGeom = { cardRectsRaw, labelRects, roomRects, titleRects, keyRoom, corrX, corrY, ringX, ringY };

  for (const e of spec.edges) {
    const sections = laidEdges.get(e.key);
    if (!sections) continue;
    const pts = sectionsToPoints(sections);
    if (pts.length < 2) continue;
    basePts.set(e.key, pts);
    const g = svgEl('g', { class: 'edge base ' + (e.cls || '') });
    decorateEdgeGroup(g, e);
    paintEdge(g, e, pts, 'base', null);
    baseGroup.appendChild(g);
    edgeEls.set(e.key, g);
    edgeData.set(e.key, e);
    edgeMode.set(e.key, 'base');
  }

  edgesSvg.appendChild(baseGroup);
  edgesSvg.appendChild(gFill);
  edgesSvg.appendChild(gOutline);
  edgesSvg.appendChild(selGroup);
  snapOutlines();
}

function restoreBaseEdge(key, g) {
  baseGroup.appendChild(g);
  g.classList.remove('show', 'sel');
  g.classList.add('base');
  paintEdge(g, edgeData.get(key), basePts.get(key), 'base', null);
  edgeMode.set(key, 'base');
}

/* Applies the line focus of the All tables view: the selected or hovered
   table's own lines are routed around the cards in full ink, everything
   else fades. The whole batch shares one hard 60 ms router budget and
   at most 24 searched routes; past either bound a line keeps its simple
   base route (still in full ink when it belongs to the focused table). */
function applyEdgeFocus() {
  if (!selGroup || !allGeom || !state.lastSpec || !state.layout) return;
  const spec = state.lastSpec;
  const focusId = state.hoverId || playerStepTable() || previewMapFocus() || state.sel || state.impact;
  const focusKey = (focusId || '') + '|' + (state.impact || '') + '|' + state.renderSeq;
  if (focusKey === lastFocusKey) return;
  lastFocusKey = focusKey;

  if (!focusId) {
    for (const [key, g] of edgeEls) {
      if (edgeMode.get(key) === 'sel') restoreBaseEdge(key, g);
      g.classList.remove('dim');
    }
    return;
  }

  const keep = state.impact ? impactSet(state.impact) : new Set([focusId]);
  const placedLabels = [];
  const routedPrev = [];
  // a hard budget well inside the 60 ms the router may take, so a
  // selection always lands well under 100 ms even on a loaded machine;
  // past it the remaining lines keep their simple route, in full ink
  const deadline = performance.now() + 25;
  routeDeadline = deadline;
  let routed = 0;
  let idx = 0;
  for (const e of spec.edges) {
    idx++;
    const g = edgeEls.get(e.key);
    if (!g) continue;
    if (!keep.has(e.from) && !keep.has(e.to)) {
      if (edgeMode.get(e.key) === 'sel') restoreBaseEdge(e.key, g);
      g.classList.add('dim');
      continue;
    }
    const a = allGeom.cardRectsRaw.get(e.fromKey);
    const b = allGeom.cardRectsRaw.get(e.toKey);
    let pts = basePts.get(e.key);
    if (a && b && pts && routed < 24 && performance.now() < deadline) {
      const endRooms = new Set([allGeom.keyRoom.get(e.fromKey), allGeom.keyRoom.get(e.toKey)].filter(Boolean));
      const obstacles = [];
      for (const [k, r] of allGeom.cardRectsRaw) {
        if (k === e.fromKey || k === e.toKey) continue;
        obstacles.push(r);
      }
      for (const [k, r] of allGeom.roomRects) {
        if (endRooms.has(k)) continue;
        obstacles.push(r);
      }
      for (const t of allGeom.titleRects) obstacles.push(t);
      const bias = (idx % 4) * 12;
      pts = routeRoomLink(a, b, obstacles, routedPrev, allGeom.corrX, allGeom.corrY, 6, allGeom.ringX, allGeom.ringY, bias, e.schemaAnchors || null);
      routedPrev.push(pts);
      routed++;
    }
    pts = finishSchemaRoute(e, pts);
    selGroup.appendChild(g);
    g.classList.remove('base', 'dim');
    g.classList.add('show', 'sel');
    paintEdge(g, e, pts, 'sel', placedLabels);
    edgeMode.set(e.key, 'sel');
  }
}

/* Hover preview in the All tables view: resting the pointer on a card
   for 150 ms focuses its lines, leaving clears the focus. */
function scheduleHover(id) {
  if (state.view.kind !== 'all') return;
  clearTimeout(hoverTimer);
  hoverTimer = setTimeout(() => {
    hoverTimer = null;
    if (state.hoverId !== id) {
      state.hoverId = id;
      applyHighlight();
    }
  }, 150);
}
function clearHover() {
  clearTimeout(hoverTimer);
  hoverTimer = null;
  if (state.hoverId != null) {
    state.hoverId = null;
    applyHighlight();
  }
}

/* ---------------------------------------------------------------- canvas render */

async function renderCanvasInner() {
  const seq = ++state.renderSeq;
  const empty = $('#canvas-empty');
  clear(empty);
  empty.hidden = true;
  cardEls = new Map();
  state.layout = null;
  // the cards are about to be rebuilt: no hover preview survives that
  state.hoverId = null;
  clearTimeout(hoverTimer);
  hoverTimer = null;
  selGroup = null;
  baseGroup = null;
  allGeom = null;
  lastFocusKey = '';
  // each render measures its new cards in its own hidden container, so
  // overlapping renders cannot disturb each other and the current map
  // stays visible until the new layout is ready: the canvas never blanks
  const measure = el('div', 'measure');
  layer.appendChild(measure);

  if (!tables.length) {
    measure.remove();
    empty.hidden = false;
    empty.appendChild(el('h2', null, 'No tables on this map yet'));
    empty.appendChild(el('p', null, 'Run the scan again once there are schema files, then rebuild the map.'));
    markReady();
    return;
  }
  if (state.view.kind === 'recent' && !tables.some(t => t.recent)) {
    measure.remove();
    empty.hidden = false;
    empty.appendChild(el('h2', null, 'No recent work'));
    empty.appendChild(el('p', null, 'Recent work appears here after the next round of changes.'));
    markReady();
    return;
  }

  try {
    const spec = buildViewSpec();
    // large plans start in compact form: a full-card layout would be
    // discarded by the fit anyway, and costs a second pass
    if (state.autoFit && !state.compact && viewHasCards() && spec.cards.length > 40) {
      state.compact = true;
    }
    layer.classList.toggle('compact', state.compact);
    layer.dataset.view = state.view.kind;
    if (!spec.cards.length) {
      empty.hidden = false;
      empty.appendChild(el('h2', null, 'Nothing to show in this view'));
      markReady();
      return;
    }
    measure.style.width = Math.max(1200, parseInt(cardsEl.style.width, 10) || 0) + 'px';
    for (const c of spec.cards) measure.appendChild(c.el);
    for (const c of spec.cards) {
      c.w = c.el.offsetWidth || c.w;
      c.h = c.el.offsetHeight || c.h;
    }
    state.lastSpec = spec;

    let result = null;
    if (state.view.kind === 'overview') {
      result = await bestOverviewLayout(spec);
    } else if (state.view.kind === 'area') {
      result = layoutAreaView(spec);
    } else {
      result = packCardView(spec);
    }
    if (!result && elk) {
      try { result = await elk.layout(buildElkGraph(spec)); } catch (e) { result = null; }
    }
    if (seq !== state.renderSeq) return; // a newer render took over

    let positions;
    let laidEdges;
    let W;
    let H;
    if (result) {
      positions = new Map();
      walkPositions(result, 0, 0, positions);
      laidEdges = new Map();
      // the overview keeps the winning arrangement but routes its own
      // lines, so every line gets its own track and its own label spot
      if (state.view.kind !== 'overview') collectEdges(result, positions, laidEdges);
      if (state.view.kind === 'all') {
        // the All tables view draws simple routes once for every line;
        // the search router only runs for the focused table's lines
        baseRoutes(spec, positions, laidEdges);
      } else {
        routeAllEdges(spec, positions, laidEdges);
      }
      W = result.width;
      H = result.height;
    } else {
      const fb = fallbackLayout(spec);
      positions = fb.positions;
      laidEdges = fb.edges;
      W = fb.width;
      H = fb.height;
    }
    // the swap: the old map is replaced in one synchronous step
    clear(cardsEl);
    clear(roomsEl);
    while (measure.firstChild) cardsEl.appendChild(measure.firstChild);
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
      if (c.oroom) {
        c.el.style.width = p.w + 'px';
        c.el.style.height = p.h + 'px';
      }
      if (c.table) cardEls.set(c.table, c.el);
    }
    for (const room of spec.rooms) {
      const p = positions.get(room.key);
      if (!p) continue;
      const label2 = roomLabelEl(room);
      label2.style.left = (p.x + 14) + 'px';
      label2.style.top = (p.y + 12) + 'px';
      // in compact mode the title may overhang the room a little rather
      // than ellipsize; it never wraps into the cards
      label2.style.maxWidth = Math.max(140, state.compact ? p.w + 60 : p.w - 28) + 'px';
      roomsEl.appendChild(label2);
    }
    // fit to the rooms and cards actually drawn, not to the edge-routing
    // channels ELK may add around them
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const grow = (p) => {
      if (!p) return;
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + p.w);
      maxY = Math.max(maxY, p.y + p.h);
    };
    for (const c of spec.cards) grow(positions.get(c.key));
    for (const room of spec.rooms) grow(positions.get(room.key));
    if (minX < maxX) {
      state.layout.cx = minX;
      state.layout.cy = minY;
      state.layout.cw = maxX - minX;
      state.layout.ch = maxY - minY;
    }
    if (state.view.kind === 'all') drawAllViewEdges(spec, laidEdges, positions);
    else drawEdges(spec, laidEdges, positions);
    applyHighlight();
    if (!state.player) renderCallouts();
    if (state.autoFit) fitView(false);
    else applyTransform(false);
    if (state.player) {
      // a re-layout moves the cards: frame the step, place the callouts
      // in the free space that leaves, and frame once more with them
      frameStep();
      renderCallouts();
      frameStep();
    }
    markReady();
  } catch (err) {
    // never leave a blank canvas: say what happened instead
    if (seq === state.renderSeq) {
      clear(cardsEl);
      clear(roomsEl);
      clear(calloutsEl);
      clear(edgesSvg);
      empty.hidden = false;
      empty.appendChild(el('h2', null, 'This view could not be drawn'));
      empty.appendChild(el('p', null, 'Something in the map data confused the layout. Try another view, or rebuild the map.'));
      markReady();
    }
  } finally {
    measure.remove();
  }
}

/* Wrapper: measures how long a layout takes, for the performance budget. */
async function renderCanvas() {
  const catalog = state.view.kind === 'tables';
  canvas.hidden = catalog;
  $('#tables-catalog').hidden = !catalog;
  if (catalog) {
    // Cancel an in-flight layout and do not measure a hidden canvas.
    state.renderSeq++;
    state.layout = null;
    if (state.player) closePlayer();
    renderTablesCatalog();
    markReady();
    return;
  }
  const t0 = performance.now();
  await renderCanvasInner();
  try { performance.measure('dbplan-layout', { start: t0, end: performance.now() }); } catch (e) { /* older engines */ }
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

/* The table of the player's current step, while a tour, a journey or the
   steps of an ask answer are playing. */
function playerStepTable() {
  const p = state.player;
  if (!p) return null;
  const step = p.steps[p.i];
  return step && byId.has(step.table) ? step.table : null;
}

function applyHighlight() {
  const sel = state.sel;
  const impact = state.impact;
  // while the player runs, its current step drives the highlight: the
  // step's card gets the selected look, the tables of the earlier steps
  // stay at full strength, and the other cards and lines dim the way a
  // selection dims them. Closing the player restores the old highlight.
  const stepTable = playerStepTable();
  const previewFocus = previewMapFocus();
  const focus = stepTable || previewFocus || sel;
  const askIds = new Set(state.ask.tables.map(t => t.id));
  let keep = new Set();
  if (stepTable && state.player) {
    keep.add(stepTable);
    for (let j = 0; j < state.player.i; j++) {
      const t = state.player.steps[j] && state.player.steps[j].table;
      if (t && byId.has(t)) keep.add(t);
    }
  } else if (focus) {
    keep.add(focus);
    for (const r of (relsOut.get(focus) || [])) keep.add(r.to);
    for (const r of (relsIn.get(focus) || [])) keep.add(r.from);
  }
  if (impact) keep = impactSet(impact);
  for (const [id, card] of cardEls) {
    card.classList.toggle('selected', id === focus);
    card.classList.toggle('dim', (!!focus || !!impact) && !keep.has(id));
    card.classList.toggle('impact', !!impact && keep.has(id) && id !== impact);
    card.classList.toggle('ask-hit', askIds.has(id));
  }
  // the All tables view manages its own lines: faint base routes plus
  // the focused table's lines routed around the cards
  if (state.view.kind === 'all' && selGroup) { applyEdgeFocus(); return; }
  for (const [key, g] of edgeEls) {
    const e = edgeData.get(key);
    if (!e) continue;
    const touches = focus && (e.from === focus || e.to === focus);
    const impactTouch = impact && (e.from === impact || e.to === impact || keep.has(e.from) || keep.has(e.to));
    g.classList.toggle('show', !!touches || !!e.alwaysLabel || (!!impact && !!impactTouch));
    g.classList.toggle('dim', (!!focus && !touches) || (!!impact && !impactTouch));
  }
}

/* ---------------------------------------------------------------- callouts */

/* Point on the boundary of rect r in the direction of `toward`. */
function edgePoint(r, toward) {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const dx = toward.x - cx;
  const dy = toward.y - cy;
  if (!dx && !dy) return { x: cx, y: cy };
  const sx = dx ? (r.w / 2) / Math.abs(dx) : Infinity;
  const sy = dy ? (r.h / 2) / Math.abs(dy) : Infinity;
  const s = Math.min(sx, sy);
  return { x: cx + dx * s, y: cy + dy * s };
}

/* A step's action in plain words. The contract allows read, write and
   delete; anything else is shown as it was written. */
const ACTION_WORDS = { read: 'Read here', write: 'Written here', 'delete': 'Deleted here' };

/* Callouts sit in free space beside the table they talk about, never on
   top of it or another card of the story, with a short leader line. */
function renderCallouts() {
  clear(calloutsEl);
  state.calloutBoxes = [];
  const L = state.layout;
  if (!L || !state.callouts.length) return;
  const spec = state.lastSpec;
  const cardRects = new Map();
  const roomTitles = [];
  if (spec) {
    for (const c of spec.cards) {
      if (!c.table) continue;
      const p = L.positions.get(c.key);
      if (p) cardRects.set(c.table, { x: p.x, y: p.y, w: p.w, h: p.h });
    }
    for (const room of spec.rooms) {
      const p = L.positions.get(room.key);
      if (p) roomTitles.push({ x: p.x + 8, y: p.y + 4, w: Math.min(p.w - 16, 360), h: 48 });
    }
  }
  // cards of the story must never be covered
  const story = new Set();
  if (state.player) for (const st of state.player.steps) story.add(st.table);
  for (const t of state.ask.tables) story.add(t.id);
  const placed = [];
  const leaders = svgEl('svg', { class: 'leaders', width: L.w, height: L.h });
  calloutsEl.appendChild(leaders);
  const CW = 240;
  // while the player runs, callouts stay inside the free space the
  // framing leaves: behind the top bar or the bottom stack they would
  // be invisible
  const free = state.player ? freeRect() : null;
  const tf = state.transform;
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];
  for (const c of state.callouts) {
    const p = L.positions.get('n:' + c.table);
    if (!p) continue;
    const box = el('div', 'callout');
    // the player keeps the title and the step count; the callout carries
    // the note, so the text is not written twice
    if (c.kind !== 'player' && c.title) box.appendChild(el('div', 'callout-title', c.title));
    if (c.note) box.appendChild(el('div', 'callout-note', c.note));
    if (c.action) box.appendChild(el('div', 'callout-action', ACTION_WORDS[c.action] || c.action));
    box.style.left = '-9999px';
    box.style.top = '0px';
    calloutsEl.appendChild(box);
    const CH = box.offsetHeight || 60;
    const hard = new Set(story);
    hard.add(c.table);
    // candidate spots around the table, near to far, in eight directions
    const cands = [];
    for (const dist of [18, 70, 140, 220, 320]) {
      for (const d of dirs) {
        let x;
        let y;
        if (d[0] && d[1]) {
          x = d[0] > 0 ? p.x + p.w + dist : p.x - CW - dist;
          y = d[1] > 0 ? p.y + p.h + dist : p.y - CH - dist;
        } else if (d[0]) {
          x = d[0] > 0 ? p.x + p.w + dist : p.x - CW - dist;
          y = p.y + p.h / 2 - CH / 2;
        } else {
          x = p.x + p.w / 2 - CW / 2;
          y = d[1] > 0 ? p.y + p.h + dist : p.y - CH - dist;
        }
        cands.push({ x, y, dist });
      }
    }
    let bestBox = null;
    let bestScore = Infinity;
    for (const cd of cands) {
      const r = { x: cd.x, y: cd.y, w: CW, h: CH };
      let score = cd.dist * 0.01; // prefer spots near the table
      if (r.x < 0 || r.y < 0 || r.x + CW > L.w || r.y + CH > L.h) score += 1e6;
      if (free) {
        const sx = tf.x + r.x * tf.k;
        const sy = tf.y + r.y * tf.k;
        if (sx < free.x || sy < free.y || sx + CW * tf.k > free.x + free.w || sy + CH * tf.k > free.y + free.h) score += 1e6;
      }
      for (const [tid, cr] of cardRects) {
        const ov = overlapArea(r, { x: cr.x - 6, y: cr.y - 6, w: cr.w + 12, h: cr.h + 12 });
        if (!ov) continue;
        score += hard.has(tid) ? 1e6 + ov : ov;
      }
      for (const rt of roomTitles) score += 0.5 * overlapArea(r, rt);
      for (const a of placed) score += 2 * overlapArea(r, a);
      if (score < bestScore) { bestScore = score; bestBox = r; }
    }
    // keep the callout on the drawn map
    bestBox.x = clamp(bestBox.x, 0, Math.max(0, L.w - CW));
    bestBox.y = clamp(bestBox.y, 0, Math.max(0, L.h - CH));
    if (free && c.kind !== 'player') {
      // while the player runs, a callout that cannot sit inside the free
      // space stays hidden rather than poking out at the screen edge
      const sx = tf.x + bestBox.x * tf.k;
      const sy = tf.y + bestBox.y * tf.k;
      if (sx < free.x || sy < free.y || sx + CW * tf.k > free.x + free.w || sy + CH * tf.k > free.y + free.h) {
        box.remove();
        continue;
      }
    }
    box.style.left = bestBox.x + 'px';
    box.style.top = bestBox.y + 'px';
    placed.push(bestBox);
    // the framing of a player step looks its own callout up by kind and table
    bestBox.kind = c.kind;
    bestBox.table = c.table;
    state.calloutBoxes.push(bestBox);
    // short leader line from the callout to the table
    const from = edgePoint(bestBox, { x: p.x + p.w / 2, y: p.y + p.h / 2 });
    const to = edgePoint({ x: p.x, y: p.y, w: p.w, h: p.h }, { x: bestBox.x + CW / 2, y: bestBox.y + CH / 2 });
    leaders.appendChild(svgEl('line', { class: 'leader', x1: from.x, y1: from.y, x2: to.x, y2: to.y }));
  }
}

/* ---------------------------------------------------------------- selection and navigation */

let focusReturn = null;

/* Remember where focus came from so closing the panel can give it back.
   Body is not a useful target; an explicit element wins. */
function rememberFocus(el) {
  if (el && el !== document.body && typeof el.focus === 'function') focusReturn = el;
}

function selectTable(id) {
  const t = byId.get(id);
  if (!t) return;
  const catalog = state.view.kind === 'tables';
  const needView = !catalog && !viewIncludes(id);
  if (!state.panel) rememberFocus(document.activeElement);
  state.sel = id;
  state.impact = null;
  state.panel = { kind: 'table', id };
  if (needView) {
    const area = areaOfTable.get(id);
    if (area) state.view = { kind: 'area', area };
    else state.view = { kind: 'all', area: null };
    state.autoFit = true;
    state.compact = false;
    navigate(() => {});
    focusPanel(panelEl);
    return;
  }
  const h = hashFor();
  if (location.hash !== h) { suppressHash = true; location.hash = h; }
  if (catalog) renderTablesCatalog();
  else {
    applyHighlight();
    renderCallouts();
  }
  renderPanel();
  renderBreadcrumb();
  panelEl.hidden = false;
  focusPanel(panelEl);
  afterPanelToggle();
  announce(label(t) + ' selected');
}

function openArea(id) {
  if (!areaById.has(id)) return;
  state.panel = null;
  navigate((s) => { s.view = { kind: 'area', area: id }; s.sel = null; });
}

function openOverview() {
  state.panel = null;
  if (areas.length > 1) navigate((s) => { s.view = { kind: 'overview', area: null }; s.sel = null; });
  else if (areas.length === 1) navigate((s) => { s.view = { kind: 'area', area: areas[0].id }; s.sel = null; });
  else openSchema();
}

function openSchema(id = state.sel) {
  const selected = byId.has(id) ? id : null;
  state.panel = selected ? { kind: 'table', id: selected } : null;
  navigate((s) => { s.view = { kind: 'all', area: null }; s.sel = selected; });
  $('#view-switch [data-view="all"]').focus({ preventScroll: true });
}

function openTables() {
  state.panel = state.sel ? { kind: 'table', id: state.sel } : null;
  navigate((s) => { s.view = { kind: 'tables', area: null }; });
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
  if (!state.panel) rememberFocus(document.activeElement);
  state.panel = p;
  renderPanel();
  panelEl.hidden = false;
  focusPanel(panelEl);
  afterPanelToggle();
}

/* Focus moves to the panel heading, not the container: no ring around
   the whole panel, and Tab continues into its controls. */
function focusPanel(root) {
  const h = root.querySelector('.panel-title');
  if (h) h.focus({ preventScroll: true });
  else root.focus({ preventScroll: true });
}

function closePanel() {
  const had = !!state.panel;
  clearPreviewMapFocus(false);
  state.panel = null;
  state.impact = null;
  panelEl.hidden = true;
  panelEl.classList.remove('preview-panel');
  panelEl.classList.remove('preview-map-focused');
  clear(panelEl);
  if (state.sel) {
    state.sel = null;
    const h = hashFor();
    if (location.hash !== h) { suppressHash = true; location.hash = h; }
    if (state.view.kind === 'tables') renderTablesCatalog();
    else applyHighlight();
    renderBreadcrumb();
  }
  if (had && focusReturn && document.contains(focusReturn) && typeof focusReturn.focus === 'function') {
    focusReturn.focus({ preventScroll: true });
  }
  focusReturn = null;
  afterPanelToggle();
}

function panelHead(title, real, summary, badges, onClose) {
  const head = el('div', 'panel-head');
  const text = el('div', 'panel-head-text');
  const titleEl = el('div', 'panel-title', title);
  // focus lands on the heading, so no ring is drawn around the container
  titleEl.tabIndex = -1;
  text.appendChild(titleEl);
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
  close.addEventListener('click', onClose || closePanel);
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
  const p = state.panel;
  const previewOpen = !!p && p.kind === 'preview';
  panelEl.classList.toggle('preview-panel', previewOpen);
  if (!previewOpen) clearPreviewMapFocus(false);
  if (!p) { panelEl.hidden = true; clear(panelEl); return; }
  panelEl.hidden = false;
  clear(panelEl);
  if (p.kind === 'table') renderTablePanel(byId.get(p.id));
  else if (p.kind === 'health') renderHealthPanel();
  else if (p.kind === 'recent') renderRecentPanel();
  else if (p.kind === 'journeys') renderJourneysPanel();
  else if (p.kind === 'preview') renderPreviewPanel();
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
  if (state.view.kind !== 'all') acts.appendChild(smallButton('Show in Schema', () => openSchema(t.id)));
  const impactBtn = el('button', 'btn', 'What breaks if I change this?');
  impactBtn.type = 'button';
  impactBtn.setAttribute('data-testid', 'impact-button');
  impactBtn.addEventListener('click', () => {
    if (state.view.kind === 'tables') openSchema(t.id);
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
      const active = labelIsActive(verb);
      s.appendChild(document.createTextNode('Each ' + low(singular(label(t))) + ' '));
      if (active) {
        s.appendChild(document.createTextNode(verb + ' one '));
      } else {
        s.appendChild(document.createTextNode((r.optional ? 'can be ' : 'is ') + verb + ' one '));
      }
      s.appendChild(linkButton(low(singular(label(to))), () => selectTable(to.id)));
      s.appendChild(document.createTextNode(active && r.optional ? ' (optional).' : '.'));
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
      const subj = low(singular(label(t)));
      s.appendChild(document.createTextNode(cap(article(subj)) + subj + ' can have many '));
      s.appendChild(linkButton(low(plural(label(from))), () => selectTable(from.id)));
      s.appendChild(document.createTextNode(r.optional ? ' (optional).' : '.'));
    }
    sentences.appendChild(s);
  }
  if (!any) sentences.appendChild(el('p', 'muted', 'Nothing points at this table and it points at nothing.'));
  conn.appendChild(sentences);
  body.appendChild(conn);

  if (meta.dialect === 'postgres' && ((t.rls && t.rls.enabled) || (t.policies || []).length || rlsUnknown(t).length)) {
    body.appendChild(accessSection(t));
  }

  if ((t.usedBy || []).length) {
    const used = section('Used by');
    for (const u of t.usedBy) {
      const row = el('div', 'usage-row');
      const opWrap = el('span', 'usage-op');
      opWrap.appendChild(tag(u.op, u.op === 'delete' ? 'high' : u.op === 'write' ? 'medium' : 'plain'));
      row.appendChild(opWrap);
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
  const unknown = rlsUnknown(t);
  const rlsOn = t.rls && t.rls.enabled;
  sec.appendChild(el('p', null, unknown.length
    ? 'Row level security is uncertain because dynamic SQL could change it. These rules apply when it is on.'
    : rlsOn
      ? 'Row level security is on. These rules decide who can read and change rows through the API.'
      : 'Row level security is off. Anyone holding the public key can read and change every row.'));
  for (const u of unknown) {
    const field = u.field === 'forced' ? 'Force row level security' : 'Row level security';
    const source = u.file ? u.file + (u.line ? ':' + u.line : '') : 'unknown source';
    sec.appendChild(el('p', 'muted', field + ' is uncertain. Dynamic SQL source: ' + source + '.'));
  }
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
    sec.appendChild(el('p', 'muted', unknown.length
      ? 'No policies are defined. Access cannot be determined while row level security is uncertain.'
      : rlsOn ? 'No policies: nobody can read this table through the API. Only the server can.' : 'No policies are defined.'));
  }
  return sec;
}

function findingCard(f, inTable) {
  const card = el('div', 'finding');
  const title = el('div', 'finding-title');
  // within a severity group the group title carries the colour; a single
  // finding in a table panel keeps its own tag
  if (inTable) title.appendChild(tag(f.severity, f.severity === 'high' ? 'high' : f.severity === 'medium' ? 'medium' : 'low'));
  title.appendChild(el('span', null, f.title));
  card.appendChild(title);
  if (f.detail) card.appendChild(el('div', 'finding-detail', f.detail));
  const acts = el('div', 'finding-actions');
  if (f.table && byId.has(f.table) && !inTable) {
    acts.appendChild(linkButton('Show on map', () => {
      if (state.view.kind === 'tables') openSchema(f.table);
      else selectTable(f.table);
    }));
  }
  if (f.fix) {
    const cp = linkButton('Copy fix request', () => copyText(f.fix, cp));
    acts.appendChild(cp);
  }
  const dismissed = state.dismissed.has(f.id);
  const qb = el('button', 'quiet-btn', dismissed ? 'Restore' : 'Not a problem');
  qb.type = 'button';
  qb.addEventListener('click', () => {
    if (dismissed) state.dismissed.delete(f.id); else state.dismissed.add(f.id);
    store.set('dbplan.dismissed', JSON.stringify(Array.from(state.dismissed)));
    renderPanel();
    renderHealthCount();
    renderCanvas();
  });
  acts.appendChild(qb);
  card.appendChild(acts);
  return card;
}

function renderHealthPanel() {
  if (exported && !findings.length && !checks.length) {
    panelEl.appendChild(panelHead('Health', null, 'No findings or check results are included in this copy.', null));
    return;
  }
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
      const sec = section(null);
      const h = el('h3');
      h.appendChild(el('span', 'sev-dot ' + sev));
      h.appendChild(document.createTextNode(sev === 'high' ? 'High' : sev === 'medium' ? 'Medium' : 'Low'));
      sec.appendChild(h);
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
      const card = el('div', 'finding');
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
    row.appendChild(smallButton('Play', () => {
      // starting a journey closes the Journeys panel
      if (state.panel && state.panel.kind === 'journeys') closePanel();
      startPlayer('journey', j.name, j.steps || []);
    }));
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

/* ---------------------------------------------------------------- migration preview */

function openPreview() {
  if (!exported) openPanel({ kind: 'preview' });
}

function previewText(value, fallback = '') {
  return value == null ? fallback : String(value);
}

function previewDependencyLabel(kind) {
  const value = previewText(kind, 'Dependency');
  if (value === 'fk') return 'Foreign key';
  if (value === 'view') return 'View';
  if (value === 'function') return 'Function';
  return humanize(value);
}

function renderPreviewPanel() {
  const partialBadge = tag('Partial preview', 'medium');
  partialBadge.id = 'preview-partial-badge';
  partialBadge.classList.add('preview-partial-badge');
  partialBadge.hidden = true;
  partialBadge.setAttribute('role', 'status');
  partialBadge.setAttribute('aria-label', 'Partial preview: some SQL may have been skipped');
  partialBadge.title = 'Some SQL may have been skipped. The full warning is beside the results.';
  // Offline panels keep their original header. The served panel updates this
  // badge in place, so a result never rebuilds the form or moves its focus.
  const badges = served && !exported ? [partialBadge] : [];
  panelEl.appendChild(panelHead('Migration preview', null,
    'Check draft SQL against this map. Nothing is executed or saved.', badges));
  const body = el('div', 'panel-body');
  if (!served || exported) {
    const sec = section('Local server needed');
    sec.appendChild(el('p', null, 'Migration preview needs the local server. Run node dbplan/serve.mjs in the project folder, then open the address it prints.'));
    sec.appendChild(el('p', 'muted', 'This offline page cannot send SQL. No draft has been saved.'));
    body.appendChild(sec);
    panelEl.appendChild(body);
    return;
  }

  const form = el('form', 'preview-form');
  form.id = 'preview-form';
  form.autocomplete = 'off';
  form.addEventListener('submit', previewSubmit);
  const labelEl = el('label', 'preview-label', 'Draft SQL');
  labelEl.htmlFor = 'preview-sql';
  form.appendChild(labelEl);
  const input = el('textarea', 'preview-sql');
  input.id = 'preview-sql';
  input.name = 'sql';
  input.rows = 8;
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.setAttribute('autocapitalize', 'off');
  input.setAttribute('aria-describedby', 'preview-scope');
  input.placeholder = 'ALTER TABLE orders ADD COLUMN refunded_at timestamptz;';
  input.value = state.preview.sql;
  input.addEventListener('input', () => {
    state.preview.sql = input.value;
    invalidatePreview();
    renderPreviewStatus();
  });
  form.appendChild(input);
  const scope = el('p', 'preview-scope', 'Recognized: ALTER TABLE ADD COLUMN, DROP COLUMN and RENAME COLUMN, and DROP TABLE. Other forms may be skipped. Structural preview only: SQL is never executed or saved, so the database can still reject the migration.');
  scope.id = 'preview-scope';
  form.appendChild(scope);
  const actions = el('div', 'panel-actions');
  const run = el('button', 'btn primary', 'Preview changes');
  run.id = 'preview-run';
  run.type = 'submit';
  actions.appendChild(run);
  const pending = el('span', 'preview-pending', 'Checking draft...');
  pending.id = 'preview-pending';
  pending.setAttribute('role', 'status');
  pending.hidden = true;
  actions.appendChild(pending);
  form.appendChild(actions);
  body.appendChild(form);
  const results = el('div', 'preview-results');
  results.id = 'preview-results';
  results.setAttribute('role', 'region');
  results.setAttribute('aria-label', 'Preview results');
  body.appendChild(results);
  panelEl.appendChild(body);
  renderPreviewStatus();
}

/* Editing invalidates the old request as well as its visible result. The
   sequence check in previewSubmit keeps an aborted response from winning. */
function invalidatePreview() {
  const p = state.preview;
  if (p.ctrl) p.ctrl.abort();
  p.seq += 1;
  p.ctrl = null;
  p.busy = false;
  p.result = null;
  p.error = '';
  p.reviewIndex = 0;
  clearPreviewMapFocus(false);
}

function renderPreviewPartialStatus() {
  const badge = $('#preview-partial-badge');
  if (!badge) return;
  const p = state.preview;
  const show = !p.busy && !p.error && !!(p.result && p.result.partial);
  badge.hidden = !show;
  // This header group contains only the partial badge; hide its margin too
  // when there is no partial result.
  if (badge.parentElement && badge.parentElement.classList.contains('panel-badges')) {
    badge.parentElement.hidden = !show;
  }
}

function renderPreviewStatus() {
  const form = $('#preview-form');
  if (!form) return;
  const busy = state.preview.busy;
  form.setAttribute('aria-busy', busy ? 'true' : 'false');
  $('#preview-run').disabled = busy;
  $('#preview-pending').hidden = !busy;
  renderPreviewResults();
}

async function previewSubmit(e) {
  if (e) e.preventDefault();
  const input = $('#preview-sql');
  if (input) state.preview.sql = input.value;
  const sql = state.preview.sql.trim();
  if (!sql) {
    invalidatePreview();
    state.preview.error = 'Paste draft SQL first.';
    renderPreviewStatus();
    if (input) input.focus();
    return;
  }
  if (!served || exported) return;

  const p = state.preview;
  p.reviewIndex = 0;
  clearPreviewMapFocus(false);
  if (p.ctrl) p.ctrl.abort();
  const seq = ++p.seq;
  const ctrl = new AbortController();
  p.ctrl = ctrl;
  p.busy = true;
  p.error = '';
  p.result = null;
  renderPreviewStatus();
  try {
    const res = await fetch('/api/preview', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dbplan-token': token },
      body: JSON.stringify({ sql }),
      signal: ctrl.signal,
    });
    let data = null;
    try { data = await res.json(); } catch (err) { data = null; }
    if (seq !== p.seq) return;
    const valid = data && typeof data === 'object' && !Array.isArray(data) && Array.isArray(data.changes);
    if (!res.ok || !valid) {
      p.error = data && typeof data.message === 'string' && data.message
        ? data.message : 'The preview could not be completed. Is the local server running and up to date?';
    } else {
      p.result = {
        changes: data.changes,
        warnings: Array.isArray(data.warnings) ? data.warnings : [],
        partial: data.partial === true,
      };
    }
  } catch (err) {
    if (seq !== p.seq || (err && err.name === 'AbortError')) return;
    p.error = 'The preview could not be sent. Is the local server still running?';
  } finally {
    if (seq === p.seq) {
      p.busy = false;
      p.ctrl = null;
      renderPreviewStatus();
      if (p.result && state.panel && state.panel.kind === 'preview') {
        const n = p.result.changes.length;
        announce(n ? 'Preview ready: ' + n + (n === 1 ? ' change.' : ' changes.') : 'Preview ready: no changes recognized.');
      }
    }
  }
}

function previewChangeTableText(c) {
  return c && typeof c.table === 'string' && c.table ? c.table : 'Unknown table';
}

/* Preview ids come from the same schema as the map. Prefer an exact id;
   the fallback matches the schema reader's case-insensitive table lookup
   without changing the spelling that is displayed. */
function previewTableById(id) {
  if (typeof id !== 'string' || !id) return null;
  if (byId.has(id)) return byId.get(id);
  const folded = id.toLowerCase();
  return tables.find(t => String(t.id).toLowerCase() === folded) || null;
}

function previewFunctionById(id) {
  if (typeof id !== 'string' || !id) return null;
  return functions_.find(f => f && f.id === id)
    || functions_.find(f => f && String(f.id).toLowerCase() === id.toLowerCase())
    || null;
}

function previewMapFocus() {
  const id = state.preview.mapFocus;
  return state.panel && state.panel.kind === 'preview' && id && byId.has(id) ? id : null;
}

function renderPreviewFocusStatus() {
  const id = previewMapFocus();
  const status = $('#preview-map-focus-status');
  const clear = $('#preview-clear-focus');
  if (status) {
    status.hidden = !id;
    status.textContent = id ? 'Map focus: ' + id + '. Draft SQL and review results are still here.' : '';
  }
  if (clear) clear.hidden = !id;
  panelEl.classList.toggle('preview-map-focused', !!id);
}

function clearPreviewMapFocus(returnFocus) {
  const had = !!state.preview.mapFocus;
  state.preview.mapFocus = null;
  panelEl.classList.remove('preview-map-focused');
  if (had) {
    applyHighlight();
    renderBreadcrumb();
  }
  renderPreviewFocusStatus();
  if (had && returnFocus) {
    const target = $('#preview-review-select') || $('#preview-review-next');
    if (target && !target.disabled) target.focus({ preventScroll: true });
  }
}

/* Highlight and pan to an existing card without selecting its details
   panel. In particular, do not call selectTable here: the draft, result and
   current review must remain in place, and keyboard focus must stay in the
   review. */
function focusPreviewTable(id) {
  const t = previewTableById(id);
  if (!t || !state.panel || state.panel.kind !== 'preview') return;
  const p = state.preview;
  p.mapFocus = t.id;
  state.sel = null;
  state.impact = null;
  state.hoverId = null;
  if (state.player) closePlayer();
  const needView = !viewIncludes(t.id);
  if (needView) {
    const area = areaOfTable.get(t.id);
    state.view = area ? { kind: 'area', area } : { kind: 'all', area: null };
    state.autoFit = true;
    state.compact = false;
    state.callouts = [];
  } else {
    state.autoFit = false;
  }
  const h = hashFor();
  if (location.hash !== h) { suppressHash = true; location.hash = h; }
  renderPreviewFocusStatus();
  renderViewSwitch();
  renderBreadcrumb();
  const done = () => {
    if (previewMapFocus() !== t.id) return;
    state.autoFit = false;
    ensureVisible(true);
    announce(label(t) + ' focused on the map. Migration preview stays open.');
  };
  if (needView) renderCanvas().then(done);
  else {
    applyHighlight();
    done();
  }
}

function setPreviewReview(index, focusTarget) {
  const result = state.preview.result;
  if (!result || !result.changes.length) return;
  const count = result.changes.length;
  const wanted = Number.isFinite(index) ? Math.trunc(index) : 0;
  state.preview.reviewIndex = (wanted % count + count) % count;
  clearPreviewMapFocus(false);
  renderPreviewResults();
  const selector = focusTarget === 'select' ? '#preview-review-select'
    : focusTarget === 'previous' ? '#preview-review-previous' : '#preview-review-next';
  const target = $(selector);
  if (target && !target.disabled) target.focus({ preventScroll: true });
}

function previewReview(changes) {
  const wrap = el('div', 'preview-review');
  const count = changes.length;
  const index = clamp(Math.trunc(state.preview.reviewIndex) || 0, 0, count - 1);
  state.preview.reviewIndex = index;
  const current = changes[index];
  const nav = el('div', 'preview-review-nav');
  nav.setAttribute('role', 'group');
  nav.setAttribute('aria-label', 'Changed table review');
  nav.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight Home End');

  const previous = smallButton('Previous table', () => setPreviewReview(index - 1, 'previous'));
  previous.id = 'preview-review-previous';
  previous.classList.add('preview-review-previous');
  previous.disabled = count < 2;
  previous.setAttribute('aria-controls', 'preview-review-card');
  const next = smallButton('Next table', () => setPreviewReview(index + 1, 'next'));
  next.id = 'preview-review-next';
  next.classList.add('preview-review-next');
  next.disabled = count < 2;
  next.setAttribute('aria-controls', 'preview-review-card');

  const picker = el('div', 'preview-review-picker');
  const labelEl = el('label', 'preview-review-label', 'Changed table');
  labelEl.htmlFor = 'preview-review-select';
  const select = el('select', 'preview-review-select');
  select.id = 'preview-review-select';
  select.setAttribute('aria-controls', 'preview-review-card');
  changes.forEach((c, i) => {
    const kind = c && typeof c.change === 'string' && c.change ? c.change : 'change';
    const option = el('option', null, (i + 1) + '. ' + previewChangeTableText(c) + ' (' + kind + ')');
    option.value = String(i);
    select.appendChild(option);
  });
  select.value = String(index);
  select.addEventListener('change', () => setPreviewReview(Number(select.value), 'select'));
  const position = el('span', 'preview-review-position', 'Table ' + (index + 1) + ' of ' + count);
  position.setAttribute('role', 'status');
  position.setAttribute('aria-live', 'polite');
  position.setAttribute('aria-atomic', 'true');
  picker.appendChild(labelEl);
  picker.appendChild(select);
  picker.appendChild(position);
  // DOM and visual order agree: picker first, then Previous and Next.
  nav.appendChild(picker);
  nav.appendChild(previous);
  nav.appendChild(next);
  nav.addEventListener('keydown', (e) => {
    // The native menu keeps its own arrow, Home and End behavior.
    if (e.target === select || e.ctrlKey || e.metaKey || e.altKey) return;
    let wanted = null;
    let target = e.target === previous ? 'previous' : 'next';
    if (e.key === 'ArrowLeft') wanted = index - 1;
    else if (e.key === 'ArrowRight') wanted = index + 1;
    else if (e.key === 'Home') wanted = 0;
    else if (e.key === 'End') wanted = count - 1;
    if (wanted == null) return;
    e.preventDefault();
    setPreviewReview(wanted, target);
  });
  wrap.appendChild(nav);

  const focusStatus = el('div', 'preview-map-focus-status');
  focusStatus.id = 'preview-map-focus-status';
  focusStatus.hidden = true;
  wrap.appendChild(focusStatus);
  const clear = smallButton('Clear map focus', () => clearPreviewMapFocus(true));
  clear.id = 'preview-clear-focus';
  clear.hidden = true;
  wrap.appendChild(clear);
  wrap.appendChild(el('p', 'preview-review-help',
    'Show on map highlights the card and keeps this draft and review open.'));

  const cardWrap = el('div', 'preview-review-card');
  cardWrap.id = 'preview-review-card';
  cardWrap.setAttribute('role', 'region');
  cardWrap.setAttribute('aria-label', 'Reviewing ' + previewChangeTableText(current));
  cardWrap.appendChild(previewChangeCard(current));
  wrap.appendChild(cardWrap);
  return wrap;
}

function renderPreviewResults() {
  renderPreviewPartialStatus();
  const root = $('#preview-results');
  if (!root) return;
  clear(root);
  const p = state.preview;
  if (p.busy || (!p.result && !p.error)) return;
  if (p.error) {
    const error = el('div', 'preview-error', p.error);
    error.setAttribute('role', 'alert');
    root.appendChild(error);
    return;
  }
  const result = p.result;
  if (!result) return;
  root.appendChild(el('p', 'preview-caveat',
    'This is a structural preview, not migration validation. SQL is not executed, so the database can still reject the migration.'));
  if (result.warnings.length) {
    const warnings = section('Line warnings');
    for (const w of result.warnings) {
      const row = el('div', 'preview-warning');
      row.appendChild(el('span', 'preview-warning-line',
        w && w.line != null ? 'Line ' + previewText(w.line) : 'Line unknown'));
      row.appendChild(el('span', 'preview-warning-message',
        previewText(w && w.message, 'No warning message was supplied.')));
      warnings.appendChild(row);
    }
    root.appendChild(warnings);
  }
  const changes = section(result.changes.length
    ? 'Changes (' + result.changes.length + ')' : 'Changes');
  // Keep the explicit warning next to the one-table review, including when
  // the reviewer moves between tables.
  if (result.partial) {
    const partial = el('div', 'dialog-warn preview-partial',
      'Partial preview: not safe to treat as complete. Some SQL may have been skipped. Review the warnings and the draft yourself.');
    partial.setAttribute('role', 'alert');
    changes.appendChild(partial);
  }
  if (!result.changes.length) {
    changes.appendChild(el('p', 'preview-empty', 'No changes were recognized in this draft.'));
  } else {
    changes.appendChild(previewReview(result.changes));
  }
  root.appendChild(changes);
  renderPreviewFocusStatus();
}

function previewColumnCell(column, side) {
  const cell = el('td', 'preview-column-cell');
  cell.setAttribute('data-label', side);
  if (!column || typeof column !== 'object') {
    cell.appendChild(el('span', 'preview-column-missing', 'Not present'));
    return cell;
  }
  // Names and types are displayed exactly as supplied. In particular, do
  // not fold case to pair renames or infer defaults and additional SQL.
  cell.appendChild(el('div', 'preview-column-name', previewText(column.name, 'Unnamed column')));
  const type = previewText(column.type);
  if (type) cell.appendChild(el('div', 'preview-column-type', type));
  return cell;
}

function previewColumnChanges(c) {
  const evidence = el('div', 'preview-evidence preview-draft-evidence');
  if (!c || !Array.isArray(c.columns)) {
    evidence.appendChild(el('h4', null, 'Column comparison'));
    evidence.appendChild(el('p', 'preview-caveat',
      'Before-and-after column data is not available in this response. The reported details are still shown; update the local server and preview again for a column comparison.'));
    return evidence;
  }
  evidence.appendChild(el('h4', null, 'Column changes in the draft'));
  if (!c.columns.length) {
    evidence.appendChild(el('p', 'preview-caveat', 'No column changes were reported for this table.'));
    return evidence;
  }
  const table = el('table', 'preview-columns');
  table.setAttribute('aria-label', 'Before and after column changes');
  const head = el('thead');
  const headRow = el('tr');
  const before = el('th', null, 'Before');
  before.scope = 'col';
  const after = el('th', null, 'After');
  after.scope = 'col';
  headRow.appendChild(before);
  headRow.appendChild(after);
  head.appendChild(headRow);
  table.appendChild(head);
  const body = el('tbody');
  for (const pair of c.columns) {
    const row = el('tr');
    row.appendChild(previewColumnCell(pair && pair.before, 'Before'));
    row.appendChild(previewColumnCell(pair && pair.after, 'After'));
    body.appendChild(row);
  }
  table.appendChild(body);
  evidence.appendChild(table);
  return evidence;
}

function previewUsageHow(c, u) {
  if (u && typeof u.how === 'string' && u.how) return u.how;
  const t = previewTableById(c && c.table);
  if (!t || !u) return '';
  const match = (t.usedBy || []).find(item => item && item.file === u.file && item.line === u.line && item.op === u.op);
  return match && typeof match.how === 'string' ? match.how : '';
}

function previewChangeCard(c) {
  const change = c && typeof c.change === 'string' ? c.change : '';
  const known = change === 'new' || change === 'changed' || change === 'removed';
  const card = el('div', 'preview-change' + (known ? ' preview-' + change : ''));
  const title = el('div', 'preview-change-title');
  const tableId = c && typeof c.table === 'string' ? c.table : '';
  const tableText = previewChangeTableText(c);
  const mapTable = previewTableById(tableId);
  if (mapTable) {
    const link = linkButton(tableText, () => focusPreviewTable(mapTable.id));
    link.setAttribute('aria-label', 'Show ' + tableText + ' on the map');
    link.title = 'Keep this preview open and focus the map card';
    title.appendChild(link);
  } else {
    title.appendChild(el('span', 'preview-table', tableText));
  }
  const tone = change === 'new' ? 'green' : change === 'removed' ? 'high' : change === 'changed' ? 'medium' : 'plain';
  title.appendChild(tag(known ? cap(change) : 'Change', tone));
  card.appendChild(title);

  card.appendChild(previewColumnChanges(c));

  const details = c && Array.isArray(c.details) ? c.details : [];
  if (details.length) {
    const evidence = el('div', 'preview-evidence preview-draft-evidence');
    evidence.appendChild(el('h4', null, 'Details'));
    const list = el('ul', 'preview-details');
    for (const d of details) list.appendChild(el('li', null, previewText(d)));
    evidence.appendChild(list);
    card.appendChild(evidence);
  }

  const dependencies = c && Array.isArray(c.dependencies) ? c.dependencies : [];
  if (dependencies.length) {
    const evidence = el('div', 'preview-evidence preview-table-evidence');
    evidence.appendChild(el('h4', null, 'Table-level dependency evidence'));
    evidence.appendChild(el('p', 'preview-caveat',
      'Existing table-level schema references in the current map. They do not prove that the exact changed column is referenced or that this draft changes these dependencies.'));
    const list = el('ul', 'preview-evidence-list');
    for (const d of dependencies) {
      const item = el('li', 'preview-dependency');
      const kind = previewDependencyLabel(d && d.kind);
      const name = previewText(d && d.name, 'Unknown dependency');
      item.appendChild(el('span', null, kind + ': '));
      const dependentTable = d && d.kind !== 'function' ? previewTableById(name) : null;
      if (dependentTable) {
        const link = linkButton(name, () => focusPreviewTable(dependentTable.id));
        link.setAttribute('aria-label', 'Show ' + name + ' on the map');
        link.title = 'Keep this preview open and focus the map card';
        item.appendChild(link);
      } else {
        item.appendChild(el('span', null, name));
      }
      if (d && d.kind === 'function') {
        const fn = previewFunctionById(name);
        if (fn && fn.file) {
          const source = fn.file + (fn.line != null ? ':' + previewText(fn.line) : '');
          item.appendChild(el('span', 'preview-dependency-source', ' · ' + source));
        }
      }
      list.appendChild(item);
    }
    evidence.appendChild(list);
    card.appendChild(evidence);
  }

  const usage = c && Array.isArray(c.usage) ? c.usage : [];
  const used = el('div', 'preview-evidence preview-table-evidence');
  used.appendChild(el('h4', null, 'Table-level usage evidence'));
  used.appendChild(el('p', 'preview-caveat',
    'Current-map file matches for this table only. They do not identify exact column references or prove that this draft breaks them.'));
  if (!usage.length) {
    used.appendChild(el('p', 'preview-caveat', 'No table-level usage is recorded for this table.'));
  }
  for (const u of usage) {
    const row = el('div', 'usage-row');
    const op = previewText(u && u.op, 'usage');
    const opWrap = el('span', 'usage-op');
    opWrap.appendChild(tag(op, op === 'delete' ? 'high' : op === 'write' ? 'medium' : 'plain'));
    row.appendChild(opWrap);
    const file = previewText(u && u.file, 'Unknown file');
    const path = el('span', 'usage-path', file);
    path.title = file;
    row.appendChild(path);
    if (u && u.line != null) row.appendChild(el('span', 'usage-line', ':' + previewText(u.line)));
    const how = previewUsageHow(c, u);
    if (how) row.appendChild(el('span', 'preview-usage-how', 'via ' + how));
    if (u && typeof u.file === 'string' && u.file) {
      const cp = smallButton('Copy', () => copyText(u.file, cp));
      row.appendChild(cp);
    }
    used.appendChild(row);
  }
  card.appendChild(used);
  return card;
}

/* ---------------------------------------------------------------- chrome: top bar, breadcrumb, view switch */

function renderHealthCount() {
  const count = $('#health-count');
  const active = findings.filter(f => !state.dismissed.has(f.id));
  const high = active.filter(f => f.severity === 'high').length;
  const med = active.filter(f => f.severity === 'medium').length;
  const low = active.filter(f => f.severity === 'low').length;
  const n = active.length;
  const parts = [];
  if (high) parts.push(high + ' high');
  if (med) parts.push(med + ' medium');
  if (low) parts.push(low + ' low');
  const status = n ? n + ' active ' + (n === 1 ? 'finding' : 'findings') + ': ' + parts.join(', ') : '';
  count.hidden = !n;
  count.textContent = n ? String(n) : '';
  count.className = 'count' + (high ? ' has-high' : med ? ' has-medium' : '');
  if (status) count.setAttribute('aria-label', status);
  else count.removeAttribute('aria-label');
  const button = $('#btn-health');
  if (status) button.setAttribute('aria-label', 'Health: ' + status);
  else button.removeAttribute('aria-label');
}

function renderChrome() {
  $('#project-name').textContent = meta.project || 'Database';
  document.title = (meta.project ? meta.project + ' · ' : '') + 'dbplan';
  renderHealthCount();
  const recentButton = $('#btn-recent');
  const tourButton = $('#btn-tour');
  const journeysButton = $('#btn-journeys');
  const previewButton = $('#btn-preview');
  if (recentButton) recentButton.hidden = !((plan.recent && plan.recent.tasks || []).length);
  if (tourButton) tourButton.hidden = !tour.length;
  if (journeysButton) journeysButton.hidden = !journeys.length;
  // demo/make.mjs --out marks the plan as exported but keeps the template.
  // Browser exports also remove this node, so both forms need optional handling.
  if (previewButton) previewButton.hidden = exported;
  syncMenuGroups();
  renderViewSwitch();
  renderBreadcrumb();
}

function renderViewSwitch() {
  const v = state.view.kind;
  const active = v === 'overview' || v === 'area' ? 'areas' : v;
  for (const button of $('#view-switch').children) {
    button.setAttribute('aria-pressed', String(button.dataset.view === active));
  }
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
  const selectedId = previewMapFocus() || state.sel;
  const selected = selectedId && byId.has(selectedId) ? byId.get(selectedId) : null;
  if (v.kind === 'overview') {
    bc.appendChild(crumb('All areas', null, true));
  } else if (v.kind === 'area') {
    bc.appendChild(crumb('All areas', openOverview));
    bc.appendChild(sep());
    const a = areaById.get(v.area);
    bc.appendChild(crumb(a ? a.name : 'Area', null, !selected));
    if (selected) {
      bc.appendChild(sep());
      bc.appendChild(crumb(label(selected), null, true));
    }
  } else if (v.kind === 'all' || v.kind === 'tables') {
    if (areas.length) {
      bc.appendChild(crumb('All areas', openOverview));
      bc.appendChild(sep());
    }
    bc.appendChild(crumb(v.kind === 'all' ? 'Schema' : 'Tables', null, !selected));
    if (selected) {
      bc.appendChild(sep());
      bc.appendChild(crumb(label(selected), null, true));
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
  const target = state.view.kind === 'tables' ? $('#view-switch [data-view="tables"]') : canvas;
  target.focus({ preventScroll: true });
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
  if (kind !== 'tour') hideTourOffer(false);
  // on phones the answer panel covers the whole map: close it so the
  // steps can be followed on the map
  if (isTouchLayout() && !askPanelEl.hidden) closeAskPanel();
  state.player = { kind, title, steps, i: 0 };
  // the player frames each step itself; a fit must not override that
  state.autoFit = false;
  renderPlayer();
  focusPlayer();
  gotoStep(0);
}

/* Focus moves into the player so the arrow keys walk the steps. Whether a
   ring is drawn follows :focus-visible: none after a mouse click, a ring
   for keyboard users. */
function focusPlayer() {
  const next = $('#player-next');
  const prev = $('#player-prev');
  const target = next && !next.disabled ? next : (prev && !prev.disabled ? prev : $('#player-close'));
  if (target) target.focus({ preventScroll: true });
}

function closePlayer() {
  const bar = $('#player');
  const hadFocus = bar.contains(document.activeElement);
  state.player = null;
  state.callouts = state.callouts.filter(c => c.kind !== 'player');
  renderPlayer();
  renderCallouts();
  // the step highlight goes away with the player
  applyHighlight();
  // focus was inside the player, which is now hidden: back to the map
  if (hadFocus) canvas.focus({ preventScroll: true });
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
  // on phones there is no room for a callout: the note stays in the player
  if (!isTouchLayout()) {
    state.callouts.push({ kind: 'player', table: step.table, note: step.note, action: step.action });
  }
  // the player's own height is part of the free space, so the bar is
  // rendered before the step is framed
  renderPlayer();
  applyHighlight();
  // frame the step, place the callouts in the free space that leaves,
  // and frame once more with them
  frameStep();
  renderCallouts();
  frameStep();
  announce('Step ' + (p.i + 1) + ' of ' + p.steps.length + ': ' + (step.title || ''));
}

function renderPlayer() {
  const bar = $('#player');
  const p = state.player;
  if (!p) { bar.hidden = true; return; }
  bar.hidden = false;
  const step = p.steps[p.i] || {};
  $('#player-title').textContent = p.title + (step.title ? ' · ' + step.title : '');
  // the player keeps the title and the step count; the note lives in the
  // callout beside the table. On phones, where there is no callout, the
  // note lives here instead.
  const note = $('#player-note');
  const showNote = isTouchLayout();
  note.hidden = !showNote;
  note.textContent = showNote ? (step.note || '') : '';
  $('#player-status').textContent = 'Step ' + (p.i + 1) + ' of ' + p.steps.length;
  $('#player-prev').disabled = p.i === 0;
  $('#player-next').disabled = p.i >= p.steps.length - 1;
  // a button that just became disabled drops focus to the body; focus
  // stays inside the player, on a button that can still be used
  const ae = document.activeElement;
  if (ae && ae !== document.body && bar.contains(ae) && ae.disabled) focusPlayer();
}

$('#player-prev').addEventListener('click', () => { if (state.player) gotoStep(state.player.i - 1); });
$('#player-next').addEventListener('click', () => { if (state.player) gotoStep(state.player.i + 1); });
$('#player-close').addEventListener('click', closePlayer);

function startTour() {
  hideTourOffer(true);
  startPlayer('tour', 'Start here', tour);
}

/* The tour offer sits above the ask bar in the bottom stack, same width,
   one line, with a close cross. Offered once, never a blocking modal. */
function showTourOffer() {
  const offer = $('#tour-offer');
  if (!offer || !tour.length) return;
  if (store.get('dbplan.tourOffered', null)) return;
  const text = $('#tour-offer-text');
  if (text) text.textContent = 'New here? Take the short tour of this map.';
  offer.hidden = false;
  afterPanelToggle();
}
function hideTourOffer(persist) {
  const offer = $('#tour-offer');
  if (offer) offer.hidden = true;
  if (persist) store.set('dbplan.tourOffered', '1');
  afterPanelToggle();
}

/* ---------------------------------------------------------------- ask */

function renderAskBar() {
  const bar = $('#ask-bar');
  if (!bar) return; // exported pages have no ask bar
  if (exported) { bar.hidden = true; return; }
  bar.hidden = false;
  const stop = $('#ask-stop');
  const send = $('#ask-send');
  const input = $('#ask-input');
  if (stop) stop.hidden = !state.ask.busy;
  if (send) send.hidden = state.ask.busy;
  if (input) input.disabled = state.ask.busy;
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
  askPanelEl.appendChild(panelHead('Ask', null, null, null, closeAskPanel));
  const body = el('div', 'panel-body');
  body.appendChild(el('p', null, 'Asking needs the local server. Run node dbplan/serve.mjs in the project folder, then open the address it prints.'));
  if (q) {
    const acts = el('div', 'panel-actions');
    const cp = smallButton('Copy question', () => copyText(q, cp));
    acts.appendChild(cp);
    body.appendChild(acts);
  }
  askPanelEl.appendChild(body);
  focusPanel(askPanelEl);
}

function askError(message) {
  showAskPanel();
  clear(askPanelEl);
  askPanelEl.appendChild(panelHead('Ask', null, null, null, closeAskPanel));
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
  askPanelEl.appendChild(panelHead('Answer', null, null, null, closeAskPanel));
  const body = el('div', 'panel-body');
  if (q) body.appendChild(el('div', 'ask-question', q));
  const md = el('div', 'md');
  renderMarkdown(obj.answer || '', md);
  body.appendChild(md);
  body.appendChild(el('div', 'ask-meta', 'Ask a follow-up below. The conversation stays in this tab.'));
  askPanelEl.appendChild(body);
  focusPanel(askPanelEl);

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

const askForm = $('#ask-form');
if (askForm) askForm.addEventListener('submit', (e) => { e.preventDefault(); askSubmit(); });
const askStop = $('#ask-stop');
if (askStop) askStop.addEventListener('click', () => { if (state.ask.ctrl) state.ask.ctrl.abort(); });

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

let exportFocusReturn = null;
function openExport() {
  exportFocusReturn = document.activeElement;
  $('#export-dialog').hidden = false;
  $('#export-go').focus();
}
function closeExport() {
  const target = exportFocusReturn;
  exportFocusReturn = null;
  $('#export-dialog').hidden = true;
  if (target && document.contains(target) && typeof target.focus === 'function') target.focus({ preventScroll: true });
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

  const doc = new DOMParser().parseFromString(pristineHTML, 'text/html');
  const root = doc.documentElement;
  root.setAttribute('data-theme', document.documentElement.dataset.theme || 'light');
  const tokenMeta2 = doc.querySelector('meta[name="dbplan-token"]');
  if (tokenMeta2) tokenMeta2.remove();
  const planEl = doc.querySelector('#plan');
  if (planEl) planEl.textContent = JSON.stringify(p).replace(/</g, '\\u003c');
  for (const sel of ['#ask-bar', '#tour-offer', '#btn-preview']) {
    const node = doc.querySelector(sel);
    if (node) node.remove();
  }
  return '<!DOCTYPE html>\n' + root.outerHTML;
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
  body.appendChild(el('p', null, 'Everything on this page comes from one file. Nothing is sent anywhere unless you ask a question or preview a draft through the local server. Preview SQL is never executed or saved.'));
  if (areas.length > 1) {
    body.appendChild(el('p', null, 'The overview is a floor plan: each room is an area, and the number on a line between two rooms counts the links between them. Click a table name in a room to open that area with the table selected.'));
  }
  const h = el('p', null, 'Keys');
  h.style.fontWeight = '600';
  body.appendChild(h);
  const list = el('div', 'sentence-list');
  const keys = [
    ['/', 'Search (or Control K)'],
    ['0', 'Fit the map to the screen'],
    ['+ and -', 'Zoom in and out'],
    ['Arrow keys', 'Move through a tour, journey or the Tools menu'],
    ['Escape', 'Close the top most panel, dialog or menu and return focus'],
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
  // the markers on the cards, in the same shapes the cards use
  const mh = el('p', null, 'Markers on the cards');
  mh.style.fontWeight = '600';
  body.appendChild(mh);
  const mlist = el('div', 'sentence-list marker-legend');
  const marker = (cls, words) => {
    const row = el('div', 'sentence');
    const m = el('span', 'col-mark');
    m.appendChild(el('span', 'col-flag ' + cls));
    row.appendChild(m);
    row.appendChild(el('span', null, words));
    mlist.appendChild(row);
  };
  marker('pk', 'Primary key: identifies one row.');
  marker('fk', 'Foreign key: links to a row in another table.');
  marker('uq', 'Unique: no two rows share this value.');
  body.appendChild(mlist);
  body.appendChild(el('p', 'muted', 'In Developer mode the cards show real names and column types; the constraint words are in the details panel and in each row\'s tooltip.'));
}

let helpFocusReturn = null;
function openHelp() {
  helpFocusReturn = document.activeElement;
  $('#help-dialog').hidden = false;
  $('#help-close').focus();
}
function closeHelp() {
  const target = helpFocusReturn;
  helpFocusReturn = null;
  $('#help-dialog').hidden = true;
  if (target && document.contains(target) && typeof target.focus === 'function') target.focus({ preventScroll: true });
}

/* ---------------------------------------------------------------- Tools menu */

function syncMenuGroups() {
  for (const group of $('#menu-pop').querySelectorAll('.menu-group')) {
    const items = Array.from(group.querySelectorAll('[role^="menuitem"]'));
    group.hidden = !items.length || items.every(item => item.hidden);
  }
}

function menuItems() {
  return Array.from($('#menu-pop').querySelectorAll('[role^="menuitem"]')).filter(item =>
    !item.closest('[hidden]') && !item.disabled && item.getAttribute('aria-disabled') !== 'true');
}

function focusMenuItem(index) {
  const items = menuItems();
  if (!items.length) { toggleMenu(false, true); return; }
  const normalized = (index + items.length) % items.length;
  for (const item of items) item.tabIndex = -1;
  const target = items[normalized];
  target.tabIndex = 0;
  target.focus({ preventScroll: true });
}

function toggleMenu(force, returnFocus = false) {
  const menu = $('#menu-pop');
  const btn = $('#btn-menu');
  const open = force != null ? Boolean(force) : menu.hidden;
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) {
    focusMenuItem(0);
    return;
  }
  for (const item of menu.querySelectorAll('[role^="menuitem"]')) item.tabIndex = -1;
  if (returnFocus) btn.focus({ preventScroll: true });
}

function bindMenuAction(selector, fn) {
  const button = $(selector);
  if (!button) return;
  button.addEventListener('click', () => {
    if (button.disabled || button.getAttribute('aria-disabled') === 'true') return;
    // Panels remember this focus and return here when they close. Dialogs
    // store it directly. The action then moves focus into its own surface.
    toggleMenu(false, true);
    fn();
  });
}

$('#menu-pop').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    toggleMenu(false, true);
    return;
  }
  if (e.key === 'Tab') {
    // Focus the trigger before the browser performs its normal Tab move.
    // The next stop is therefore the canvas, or Health for Shift + Tab.
    toggleMenu(false, true);
    return;
  }
  const items = menuItems();
  const current = items.indexOf(document.activeElement);
  let next = null;
  if (e.key === 'ArrowDown') next = current < 0 ? 0 : current + 1;
  else if (e.key === 'ArrowUp') next = current < 0 ? items.length - 1 : current - 1;
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = items.length - 1;
  if (next == null) return;
  e.preventDefault();
  e.stopPropagation();
  focusMenuItem(next);
});

$('#btn-menu').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  e.stopPropagation();
  toggleMenu(true);
  if (e.key === 'ArrowUp') focusMenuItem(menuItems().length - 1);
});

document.addEventListener('pointerdown', (e) => {
  const menu = $('#menu-pop');
  const btn = $('#btn-menu');
  if (!menu.hidden && !menu.contains(e.target) && !btn.contains(e.target)) toggleMenu(false);
});

/* ---------------------------------------------------------------- global events */

function closeTopMost() {
  if (!$('#export-dialog').hidden) { closeExport(); return; }
  if (!$('#help-dialog').hidden) { closeHelp(); return; }
  if (!$('#search-overlay').hidden) { closeSearch(); return; }
  if (!$('#menu-pop').hidden) { toggleMenu(false, true); return; }
  if (state.player) { closePlayer(); return; }
  if (!askPanelEl.hidden) { closeAskPanel(); return; }
  if (state.panel) { closePanel(); return; }
  if (state.sel) {
    state.sel = null;
    const h = hashFor();
    if (location.hash !== h) { suppressHash = true; location.hash = h; }
    if (state.view.kind === 'tables') renderTablesCatalog();
    else applyHighlight();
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
    if (!$('#menu-pop').hidden) toggleMenu(false);
    openSearch();
    return;
  }
  if (state.player && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
    e.preventDefault();
    gotoStep(state.player.i + (e.key === 'ArrowRight' ? 1 : -1));
    return;
  }
  if (state.view.kind === 'tables') return;
  if (e.key === '0') { state.autoFit = true; fitView(true); return; }
  if (e.key === '+' || e.key === '=') { state.autoFit = false; zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1.25, true); return; }
  if (e.key === '-' || e.key === '_') { state.autoFit = false; zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 0.8, true); return; }
});

const areasButton = $('#view-switch [data-view="areas"]');
areasButton.hidden = !areas.length;
areasButton.addEventListener('click', openOverview);
$('#view-switch [data-view="all"]').addEventListener('click', () => openSchema());
$('#view-switch [data-view="tables"]').addEventListener('click', openTables);
$('#btn-search').addEventListener('click', openSearch);
bindMenuAction('#btn-tour', startTour);
const tourOfferStart = $('#tour-offer-start');
if (tourOfferStart) tourOfferStart.addEventListener('click', startTour);
const tourOfferClose = $('#tour-offer-close');
if (tourOfferClose) tourOfferClose.addEventListener('click', () => hideTourOffer(true));
bindMenuAction('#btn-journeys', () => openPanel({ kind: 'journeys' }));
$('#btn-health').addEventListener('click', () => openPanel({ kind: 'health' }));
bindMenuAction('#btn-preview', openPreview);
bindMenuAction('#btn-recent', openRecent);
bindMenuAction('#btn-export', openExport);
$('#btn-theme').addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
bindMenuAction('#btn-help', openHelp);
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
  renderChrome();
  renderHelp();
  renderAskBar();
  const start = () => {
    if (!location.hash) {
      try { history.replaceState(null, '', hashFor()); } catch (e) { location.hash = hashFor(); }
    }
    const rendered = applyHash();
    if (!rendered && !ready) renderAll();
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

  watchCanvas();
  if (tour.length && !store.get('dbplan.tourOffered', null)) {
    setTimeout(showTourOffer, 600);
  }
}

boot();

})();
