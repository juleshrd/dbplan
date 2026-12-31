/* Read-only table inventory. Mounted on demand, so changing views or
   selections leaves the filters and their focus intact. */
let syncCatalogSelection;

function renderTablesCatalog() {
  if (!syncCatalogSelection) syncCatalogSelection = mountTablesCatalog($('#tables-catalog'));
  syncCatalogSelection();
}

function mountTablesCatalog(root) {

  const schemaKey = (t) => JSON.stringify(t.schema == null ? '' : String(t.schema));
  const schemaName = (t) => t.schema == null || t.schema === '' ? 'default' : String(t.schema);
  const kindKey = (t) => JSON.stringify(t.kind == null ? '' : String(t.kind));
  const kindName = (t) => t.kind == null || t.kind === '' ? 'unknown' : String(t.kind);
  const kindLabel = (kind) => {
    if (kind === 'table') return 'Table';
    if (kind === 'view') return 'View';
    if (kind === 'materialized_view') return 'Materialized view';
    const words = kind.replace(/_/g, ' ');
    return words.charAt(0).toUpperCase() + words.slice(1);
  };

  const schemas = new Map();
  const kinds = new Map();
  for (const t of tables) {
    const sKey = schemaKey(t);
    if (!schemas.has(sKey)) schemas.set(sKey, schemaName(t));
    const kKey = kindKey(t);
    if (!kinds.has(kKey)) kinds.set(kKey, kindLabel(kindName(t)));
  }

  const shell = el('div', 'tables-catalog-shell');

  const header = el('header', 'tables-catalog-header');
  const headingGroup = el('div', 'tables-catalog-heading-group');
  const heading = el('h2', 'tables-catalog-title', 'Tables');
  heading.id = 'tables-heading';
  headingGroup.appendChild(heading);
  headingGroup.appendChild(el('p', 'tables-catalog-intro',
    'Browse tables and views without opening database rows.'));
  const count = el('p', 'tables-catalog-count');
  count.id = 'tables-catalog-count';
  count.setAttribute('role', 'status');
  count.setAttribute('aria-live', 'polite');
  count.setAttribute('aria-atomic', 'true');
  header.appendChild(headingGroup);
  header.appendChild(count);

  const controls = el('div', 'tables-catalog-controls');
  controls.setAttribute('role', 'search');
  controls.setAttribute('aria-label', 'Filter table inventory');

  const searchField = el('div', 'tables-catalog-field tables-catalog-search-field');
  const searchLabel = el('label', 'tables-catalog-label', 'Search tables');
  searchLabel.setAttribute('for', 'tables-catalog-search');
  const searchInput = el('input', 'tables-catalog-search');
  searchInput.id = 'tables-catalog-search';
  searchInput.type = 'search';
  searchInput.placeholder = 'Name, label, or column';
  searchInput.autocomplete = 'off';
  searchInput.spellcheck = false;
  searchInput.setAttribute('aria-controls', 'tables-catalog-list');
  searchField.appendChild(searchLabel);
  searchField.appendChild(searchInput);

  const schemaField = el('div', 'tables-catalog-field');
  const schemaLabel = el('label', 'tables-catalog-label', 'SQL schema');
  schemaLabel.setAttribute('for', 'tables-catalog-schema');
  const schemaSelect = el('select', 'tables-catalog-select');
  schemaSelect.id = 'tables-catalog-schema';
  schemaSelect.setAttribute('aria-controls', 'tables-catalog-list');
  const allSchemas = el('option', null, 'All schemas');
  allSchemas.value = 'all';
  schemaSelect.appendChild(allSchemas);
  const sortedSchemas = Array.from(schemas.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  for (const [value, text] of sortedSchemas) {
    const option = el('option', null, text);
    option.value = value;
    schemaSelect.appendChild(option);
  }
  schemaField.appendChild(schemaLabel);
  schemaField.appendChild(schemaSelect);

  const kindField = el('div', 'tables-catalog-field');
  const kindLabelEl = el('label', 'tables-catalog-label', 'Object kind');
  kindLabelEl.setAttribute('for', 'tables-catalog-kind');
  const kindSelect = el('select', 'tables-catalog-select');
  kindSelect.id = 'tables-catalog-kind';
  kindSelect.setAttribute('aria-controls', 'tables-catalog-list');
  const allKinds = el('option', null, 'All kinds');
  allKinds.value = 'all';
  kindSelect.appendChild(allKinds);
  const sortedKinds = Array.from(kinds.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  for (const [value, text] of sortedKinds) {
    const option = el('option', null, text);
    option.value = value;
    kindSelect.appendChild(option);
  }
  kindField.appendChild(kindLabelEl);
  kindField.appendChild(kindSelect);

  controls.appendChild(searchField);
  controls.appendChild(schemaField);
  controls.appendChild(kindField);

  const empty = el('div', 'tables-catalog-empty');
  empty.id = 'tables-catalog-empty';
  empty.hidden = true;
  const emptyText = el('p', 'tables-catalog-empty-text');
  const clearButton = el('button', 'btn tables-catalog-clear', 'Clear filters');
  clearButton.id = 'tables-catalog-clear';
  clearButton.type = 'button';
  empty.appendChild(emptyText);
  empty.appendChild(clearButton);

  const list = el('ul', 'tables-catalog-list');
  list.id = 'tables-catalog-list';
  list.setAttribute('aria-label', 'Table inventory');

  shell.appendChild(header);
  shell.appendChild(controls);
  shell.appendChild(empty);
  shell.appendChild(list);

  const rows = new Map();
  for (const t of tables) {
    const columns = t.columns || [];
    const columnNames = columns.map(c => c.name).filter(Boolean);
    const searchParts = [realName(t), t.name, label(t)];
    for (const c of columns) searchParts.push(c.name, c.description, c.type);

    const item = el('li', 'tables-catalog-item');
    item.dataset.tableId = t.id;

    const itemHeading = el('div', 'tables-catalog-item-heading');
    const detail = el('button', 'tables-catalog-detail');
    detail.type = 'button';
    detail.dataset.tableId = t.id;
    detail.setAttribute('aria-label', 'View details for ' + label(t) + ' (' + realName(t) + ')');
    const detailText = el('span', 'tables-catalog-detail-text');
    detailText.appendChild(el('span', 'tables-catalog-name', label(t)));
    if (realName(t) !== label(t)) {
      detailText.appendChild(el('span', 'tables-catalog-real-name', realName(t)));
    }
    const arrow = el('span', 'tables-catalog-detail-arrow', '→');
    arrow.setAttribute('aria-hidden', 'true');
    detail.appendChild(detailText);
    detail.appendChild(arrow);

    const schemaAction = el('button', 'btn small tables-catalog-schema-action', 'Show in schema');
    schemaAction.type = 'button';
    schemaAction.dataset.tableId = t.id;
    schemaAction.hidden = true;
    schemaAction.setAttribute('aria-label', 'Show ' + label(t) + ' in schema');
    itemHeading.appendChild(detail);
    itemHeading.appendChild(schemaAction);
    item.appendChild(itemHeading);

    const badges = el('div', 'tables-catalog-badges');
    badges.appendChild(el('span', 'tables-catalog-badge tables-catalog-schema-name', schemaName(t)));
    badges.appendChild(el('span', 'tables-catalog-badge', kindLabel(kindName(t))));
    if (t.external) badges.appendChild(el('span', 'tables-catalog-badge', 'External'));
    item.appendChild(badges);

    if (t.summary) item.appendChild(el('p', 'tables-catalog-summary', t.summary));

    const outgoing = (relsOut.get(t.id) || []).length;
    const incoming = (relsIn.get(t.id) || []).length;
    const facts = el('div', 'tables-catalog-facts');
    facts.appendChild(el('span', 'tables-catalog-column-count',
      columnNames.length + (columnNames.length === 1 ? ' column' : ' columns')));
    facts.appendChild(el('span', 'tables-catalog-relationship-count',
      outgoing + incoming === 0 ? 'No relationships' : outgoing + ' outgoing · ' + incoming + ' incoming'));
    item.appendChild(facts);

    let columnText = 'No columns listed';
    if (columnNames.length) {
      const remaining = Math.max(0, columnNames.length - 4);
      columnText = 'Columns: ' + columnNames.slice(0, 4).join(', ') +
        (remaining ? ' +' + remaining + ' more' : '');
    }
    item.appendChild(el('p', 'tables-catalog-columns', columnText));

    detail.addEventListener('click', () => {
      rememberFocus(detail);
      selectTable(t.id);
    });
    schemaAction.addEventListener('click', () => openSchema(t.id));

    list.appendChild(item);
    rows.set(t.id, {
      node: item,
      detail,
      schemaAction,
      search: searchParts.filter(Boolean).join(' ').toLowerCase(),
      schemaKey: schemaKey(t),
      kindKey: kindKey(t),
    });
  }

  let selectedRow;
  function syncSelection() {
    const next = rows.get(state.sel);
    if (selectedRow === next) return;
    if (selectedRow) {
      selectedRow.node.classList.remove('selected');
      selectedRow.detail.removeAttribute('aria-current');
      selectedRow.schemaAction.hidden = true;
    }
    selectedRow = next;
    if (selectedRow) {
      selectedRow.node.classList.add('selected');
      selectedRow.detail.setAttribute('aria-current', 'true');
      selectedRow.schemaAction.hidden = false;
    }
  }

  function applyFilters() {
    const scrollTop = root.scrollTop;
    const query = searchInput.value.trim().toLowerCase();
    const schemaFilter = schemaSelect.value;
    const kindFilter = kindSelect.value;
    const filtered = !!query || schemaFilter !== 'all' || kindFilter !== 'all';
    let visible = 0;

    for (const row of rows.values()) {
      const matches = (!query || row.search.includes(query)) &&
        (schemaFilter === 'all' || row.schemaKey === schemaFilter) &&
        (kindFilter === 'all' || row.kindKey === kindFilter);
      row.node.hidden = !matches;
      if (matches) visible += 1;
    }

    const total = rows.size + (rows.size === 1 ? ' object' : ' objects');
    count.textContent = filtered ? visible + ' of ' + total : total;
    const isEmpty = visible === 0;
    empty.hidden = !isEmpty;
    list.hidden = isEmpty;
    if (isEmpty) {
      emptyText.textContent = rows.size ?
        'No tables or views match your filters.' :
        'This map has no tables or views.';
      clearButton.hidden = !filtered;
    }
    root.scrollTop = scrollTop;
  }

  searchInput.addEventListener('input', applyFilters);
  schemaSelect.addEventListener('change', applyFilters);
  kindSelect.addEventListener('change', applyFilters);
  clearButton.addEventListener('click', () => {
    searchInput.value = '';
    schemaSelect.value = 'all';
    kindSelect.value = 'all';
    applyFilters();
    searchInput.focus();
  });

  root.appendChild(shell);
  applyFilters();
  return syncSelection;
}
