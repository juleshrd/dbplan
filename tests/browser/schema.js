// playwright-cli run-code --filename=tests/browser/schema.js on the served Brewline demo.
async (page) => {
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const start = new URL(page.url());
  start.hash = '';
  const failures = [];
  const pageError = error => failures.push(error.message);
  const consoleError = message => {
    if (message.type() === 'error') failures.push(message.text());
  };
  const requestError = request => {
    if (request.failure()?.errorText !== 'net::ERR_ABORTED') {
      failures.push(`Request failed: ${new URL(request.url()).pathname}`);
    }
  };
  const httpError = response => {
    if (response.status() >= 400) failures.push(`HTTP ${response.status()}: ${new URL(response.url()).pathname}`);
  };
  page.on('pageerror', pageError);
  page.on('console', consoleError);
  page.on('requestfailed', requestError);
  page.on('response', httpError);
  const switcher = page.getByRole('group', { name: 'Database view' });
  const view = name => switcher.getByRole('button', { name, exact: true });
  const catalog = page.getByRole('region', { name: 'Tables', exact: true });
  const panel = page.getByRole('complementary', { name: 'Details' });
  const canvas = page.getByTestId('canvas');
  const orders = canvas.locator('[data-table="orders"]');
  const orderName = catalog.getByRole('button', { name: 'View details for Orders (orders)' });
  const selectedOrder = /#view=(tables|all)&sel=orders$/;

  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(start.href);
    await page.locator('html[data-ready="true"]').waitFor();
    assert(await view('Areas').getAttribute('aria-pressed') === 'true', 'Areas remains the default');
    await view('Tables').press('Enter');
    await catalog.waitFor();
    await canvas.waitFor({ state: 'hidden' });

    const query = catalog.getByRole('searchbox');
    await query.fill('shipping_address_id');
    assert(await orderName.count() === 1, 'Column search should show one matching table');
    await query.fill('no-such-object-123');
    await catalog.getByText('No tables or views match your filters.').waitFor();
    assert(await orderName.count() === 0, 'Non-matching objects should be absent');
    await catalog.getByRole('button', { name: 'Clear filters' }).click();
    assert(await query.inputValue() === '', 'Clearing filters should reset search');
    const kind = catalog.getByRole('combobox', { name: 'Object kind' });
    await kind.selectOption({ label: 'View' });
    await catalog.getByRole('button', { name: /customer_order_summary/ }).waitFor();
    assert(await orderName.count() === 0, 'Kind filter must exclude tables when looking for views');
    await kind.selectOption({ label: 'All kinds' });
    const schema = catalog.getByRole('combobox', { name: /schema/i });
    await schema.selectOption({ label: 'auth' });
    await catalog.getByRole('button', { name: /auth\.users/i }).waitFor();
    assert(await orderName.count() === 0, 'Schema filter must exclude other schemas');
    await schema.selectOption({ label: 'All schemas' });
    await query.fill('shipping_address_id');
    await orderName.press('Enter');
    await panel.getByText('shipping_address_id', { exact: true }).waitFor();
    assert(selectedOrder.test(page.url()), 'Catalog selection should be bookmarkable');
    await panel.getByRole('button', { name: 'Show in Schema' }).click();
    await page.waitForURL(/#view=all&sel=orders$/);
    await orders.waitFor();
    await catalog.waitFor({ state: 'hidden' });
    assert(await orders.evaluate(card => card.classList.contains('selected')), 'Schema should select the same table');

    await page.goBack();
    await catalog.waitFor();
    assert(await query.inputValue() === 'shipping_address_id', 'Returning to Tables should retain the filter');
    await panel.getByText('shipping_address_id', { exact: true }).waitFor();
    await panel.getByRole('button', { name: 'Close panel' }).click();
    await panel.waitFor({ state: 'hidden' });
    await page.goto(`${start.href}#view=tables&sel=orders`);
    await panel.getByText('shipping_address_id', { exact: true }).waitFor();

    await page.setViewportSize({ width: 390, height: 844 });
    await panel.getByRole('button', { name: 'Close panel' }).click();
    await catalog.waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Tables must fit the phone viewport');
    await view('Schema').click();
    await orders.waitFor();
    await view('Areas').click();
    await canvas.locator('#cards').getByText('Orders and payments', { exact: true }).waitFor();

    await page.setViewportSize({ width: 1440, height: 900 });
    await view('Tables').click();
    await page.getByTestId('preview-button').click();
    await panel.getByLabel('Draft SQL').fill('ALTER TABLE orders ADD COLUMN catalog_note text;');
    await panel.getByRole('button', { name: 'Preview changes' }).click();
    await panel.getByText('catalog_note', { exact: true }).waitFor();
    await panel.getByRole('button', { name: 'Show Orders on the map' }).click();
    await orders.waitFor();
    assert(await panel.getByLabel('Draft SQL').inputValue() === 'ALTER TABLE orders ADD COLUMN catalog_note text;',
      'Showing preview evidence on the map should keep the SQL draft');

    assert(failures.length === 0, failures.join('\n'));
    return 'Passed: Areas, catalog search and filters, keyboard selection, Schema drilldown, history and deep link, phone navigation, migration preview, console and network';
  } finally {
    page.off('pageerror', pageError);
    page.off('console', consoleError);
    page.off('requestfailed', requestError);
    page.off('response', httpError);
  }
}
