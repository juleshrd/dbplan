// render.mjs — fills assets/viewer.html into one self-contained index.html.
// Per docs/contract.md "The page": CSS, elk and the app script go into the
// template, plan.json goes into the application/json script element with "<"
// written as <, fonts become data URIs, and __CSP__ becomes a policy that
// allows only the page's own scripts (by SHA-256 hash) and connections to
// 'self'. Zero dependencies, Node 18+, ES modules.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function readText(file) {
  // HTML parsers normalize CRLF to LF inside script elements, so the bytes we
  // hash must be the bytes after that normalization.
  return readFileSync(file, 'utf-8').replace(/\r\n/g, '\n');
}

export function sha256Base64(text) {
  return createHash('sha256').update(text, 'utf-8').digest('base64');
}

const FONT_FILES = {
  __FONT_INSTRUMENT_SANS__: 'instrument-sans-latin-wght-normal.woff2',
  __FONT_IBM_PLEX_MONO_400__: 'ibm-plex-mono-latin-400-normal.woff2',
  __FONT_IBM_PLEX_MONO_500__: 'ibm-plex-mono-latin-500-normal.woff2',
};

const PLACEHOLDER_RE = /__CSP__|\/\*__CSS__\*\/|\/\*__ELK__\*\/|\/\*__APP__\*\/|__PLAN_JSON__/g;

// Renders the page. Throws a plain Error when a template placeholder or an
// asset file is missing.
export function renderPage({ plan, assetsDir }) {
  const template = readText(join(assetsDir, 'viewer.html'));
  let css = readText(join(assetsDir, 'viewer.css')) + '\n' + readText(join(assetsDir, 'viewer-tables.css'));
  const elk = readText(join(assetsDir, 'vendor', 'elk.bundled.js'));
  const viewer = readText(join(assetsDir, 'viewer.js'));
  const tablesSlot = '/*__TABLES__*/';
  if (!viewer.includes(tablesSlot)) throw new Error(`viewer.js is missing ${tablesSlot}`);
  const app = viewer.replace(tablesSlot, () => readText(join(assetsDir, 'viewer-tables.js')));

  // fonts as data URIs inside the CSS
  css = css.replace(/__FONT_[A-Z0-9_]+__/g, (m) => {
    const file = FONT_FILES[m];
    if (!file) throw new Error(`Unknown font placeholder ${m} in viewer.css`);
    const b64 = readFileSync(join(assetsDir, 'vendor', 'fonts', file)).toString('base64');
    return `data:font/woff2;base64,${b64}`;
  });

  // plan data: "<" becomes < so no scanned name or comment can
  // close the script element or inject markup
  const planJson = JSON.stringify(plan).replace(/</g, '\\u003c');

  const csp = [
    "default-src 'none'",
    `script-src 'sha256-${sha256Base64(elk)}' 'sha256-${sha256Base64(app)}'`,
    "style-src 'unsafe-inline'",
    'font-src data:',
    'img-src data:',
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');

  const parts = {
    '__CSP__': csp,
    '/*__CSS__*/': css,
    '/*__ELK__*/': elk,
    '/*__APP__*/': app,
    '__PLAN_JSON__': planJson,
  };

  // One pass over the template only: inserted content (plan data especially)
  // is never rescanned, and function replacers keep "$" sequences literal.
  const seen = new Set();
  const html = template.replace(PLACEHOLDER_RE, (m) => {
    seen.add(m);
    return parts[m];
  });
  const missing = Object.keys(parts).filter((k) => !seen.has(k));
  if (missing.length) {
    throw new Error(`viewer.html is missing placeholders: ${missing.join(', ')}`);
  }
  return html;
}
