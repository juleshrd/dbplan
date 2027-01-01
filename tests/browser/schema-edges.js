// playwright-cli run-code --filename=tests/browser/schema-edges.js on the served viewer-schema fixture.
async (page) => {
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const url = new URL(page.url());
  url.hash = 'view=all';
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(url.href);
  const canvas = page.getByTestId('canvas');
  const card = id => canvas.locator(`[data-table="${id}"]`);
  const row = (id, name) => card(id).locator(`[data-schema-column="${name}"]`);
  const edge = (id, from, to) => canvas.locator(`path.edge-line[data-relation-id="${id}"]` +
    (from ? `[data-from-column="${from}"][data-to-column="${to}"]` : ''));
  const checkPair = async (id, from, fromColumn, to, toColumn) => {
    const path = edge(id, fromColumn, toColumn);
    await path.waitFor({ state: 'attached' });
    const offsets = await path.evaluate((line, targets) => {
      const matrix = line.getScreenCTM();
      const cards = document.querySelectorAll('#cards [data-table]');
      const total = line.getTotalLength();
      return targets.map(([id, name], i) => {
        const table = [...cards].find(card => card.dataset.table === id);
        const column = [...table.querySelectorAll('[data-schema-column]')].find(row => row.dataset.schemaColumn === name);
        const bounds = column.getBoundingClientRect();
        const p = line.getPointAtLength(i ? total : 0).matrixTransform(matrix);
        return Math.hypot(p.x - (bounds.left + bounds.width / 2), p.y - (bounds.top + bounds.height / 2));
      });
    }, [[from, fromColumn], [to, toColumn]]);
    assert(offsets.every(n => n < 2), `${id}: ${fromColumn} → ${toColumn} misses its rows by ${offsets.join(', ')}px`);
  };
  const composite = 'shipments.target_site+target_node';
  const self = 'inventory.nodes.parent_site+parent_node';
  await canvas.locator('#cards .schema-card').first().waitFor();
  await row('shipments', 'target_site').waitFor();
  assert(await row('shipments', 'target_site').getAttribute('data-keys') === 'fk', 'Composite unique is not a single-column unique');
  assert(await row('inventory.identifiers', 'Code').getAttribute('data-keys') === 'pk', 'Quoted Code is the primary key');
  assert(await row('inventory.identifiers', 'code').getAttribute('data-keys') === '', 'Lowercase code is a different column');
  assert(await row('inventory.identifiers', 'Token').getAttribute('data-keys') === 'uq', 'Quoted Token has the unique constraint');
  assert(await row('inventory.identifiers', 'token').getAttribute('data-keys') === '', 'Lowercase token is not unique');
  await checkPair(composite, 'shipments', 'target_site', 'inventory.nodes', 'site_id');
  await checkPair(composite, 'shipments', 'target_node', 'inventory.nodes', 'node_id');
  await checkPair(self, 'inventory.nodes', 'parent_site', 'inventory.nodes', 'site_id');
  await checkPair(self, 'inventory.nodes', 'parent_node', 'inventory.nodes', 'node_id');
  await checkPair('named_refs.target', 'named_refs', 'target', 'inventory.identifiers', 'Code');
  const external = edge('inventory.nodes.owner_id', 'owner_id', 'id');
  assert(await external.getAttribute('data-from-anchor') === 'column', 'External FK retains its known source row');
  assert(await external.getAttribute('data-to-anchor') === 'card', 'External FK falls back to the target card');
  assert(await edge('shipments.customer_id').evaluate(line => line.parentElement.classList.contains('inferred')), 'Inferred relation stays distinct');
  assert(await edge('shipped_nodes.shipments').evaluate(line => line.parentElement.classList.contains('reads')), 'View dependency stays distinct');
  assert(await card('inventory.nodes').getByText('</script><img src=x>', { exact: true }).count() === 1, 'Quoted markup stays text');
  assert(await canvas.locator('#cards img').count() === 0, 'Quoted markup must never become an image');

  await card('shipments').press('Enter');
  await edge(composite, 'target_site', 'site_id').locator('..').and(canvas.locator('.edge.sel')).waitFor({ state: 'attached' });
  await checkPair(composite, 'shipments', 'target_site', 'inventory.nodes', 'site_id');
  await checkPair(composite, 'shipments', 'target_node', 'inventory.nodes', 'node_id');
  const zoomOut = canvas.getByRole('button', { name: 'Zoom out' });
  for (let i = 0; i < 7; i++) await zoomOut.click();
  await canvas.locator(`path[data-relation-id="${composite}"][data-from-anchor="card"]`).first().waitFor({ state: 'attached' });
  await row('shipments', 'target_site').waitFor({ state: 'hidden' });
  const zoomIn = canvas.getByRole('button', { name: 'Zoom in' });
  for (let i = 0; i < 7; i++) await zoomIn.click();
  await canvas.locator(`path[data-relation-id="${composite}"][data-from-anchor="column"]`).first().waitFor({ state: 'attached' });
  await checkPair(composite, 'shipments', 'target_site', 'inventory.nodes', 'site_id');
  return 'Passed: composite and self foreign keys, case-sensitive rows, external fallback, inferred and view links, inert SQL names, focused routes, compact zoom fallback';
}
