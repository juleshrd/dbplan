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
  const tools = page.getByRole('button', { name: 'Tools', exact: true });
  const preview = page.getByTestId('preview-button');
  const search = page.getByTestId('search-button');
  const searchDialog = page.getByRole('dialog', { name: 'Search', exact: true });
  const health = page.getByTestId('health-button');
  const hasFocus = locator => locator.evaluate(node => node === document.activeElement);
  const fitsViewport = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(start.href);
    await page.locator('html[data-ready="true"]').waitFor();
    assert(await view('Areas').getAttribute('aria-pressed') === 'true', 'Areas remains the default');
    await preview.waitFor({ state: 'hidden' });
    await tools.press('ArrowDown');
    await preview.waitFor();
    const startTour = page.getByRole('menuitem', { name: 'Start here', exact: true });
    const help = page.getByRole('menuitem', { name: /Help/ });
    assert(await hasFocus(startTour), 'Arrow Down on Tools should focus the first command');
    await page.keyboard.press('End');
    assert(await hasFocus(help), 'End should focus the last command');
    await page.keyboard.press('Escape');
    await preview.waitFor({ state: 'hidden' });
    assert(await hasFocus(tools), 'Escape should return focus to Tools');
    const mode = name => page.getByRole('menuitemradio', { name, exact: true });
    const theme = page.getByRole('menuitem', { name: /^Switch to (paper|blueprint)$/i });
    await tools.press('Enter');
    await mode('Developer').press('Enter');
    assert(await mode('Developer').getAttribute('aria-checked') === 'true', 'Tools should show the selected detail level');
    await mode('Simple').press('Enter');
    const appearance = page.locator('html');
    const initialTheme = await appearance.getAttribute('data-theme');
    await theme.press('Enter');
    assert(await appearance.getAttribute('data-theme') !== initialTheme, 'Tools should switch between Paper and Blueprint');
    await theme.press('Enter');
    await page.keyboard.press('Escape');

    await search.click();
    await searchDialog.waitFor();
    await page.keyboard.press('Escape');
    await searchDialog.waitFor({ state: 'hidden' });
    assert(await health.getByRole('status').textContent() === '8', 'Health must count all active findings, including low severity');
    await health.click();
    await panel.getByText('Health', { exact: true }).waitFor();
    await panel.getByRole('button', { name: 'Close panel' }).click();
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
    const moreFilters = catalog.getByRole('button', { name: 'More filters', exact: true });
    const kind = catalog.getByRole('combobox', { name: 'Object kind' });
    const clearAdditional = catalog.getByRole('button', { name: 'Clear additional filters' });
    await kind.waitFor({ state: 'hidden' });
    await moreFilters.press('Enter');
    await kind.selectOption({ label: 'View' });
    await catalog.getByRole('button', { name: /customer_order_summary/ }).waitFor();
    assert(await orderName.count() === 0, 'Kind filter must exclude tables when looking for views');
    await kind.press('Escape');
    await kind.waitFor({ state: 'hidden' });
    assert(await hasFocus(moreFilters), 'Escape should return focus to More filters');
    await catalog.getByText('Kind: View', { exact: true }).waitFor();
    await clearAdditional.click();
    await orderName.waitFor();
    await clearAdditional.waitFor({ state: 'hidden' });
    await moreFilters.press('Space');
    await kind.selectOption({ label: 'View' });
    await moreFilters.press('Space');
    await query.fill('shipping_address_id');
    await catalog.getByText('No tables or views match your filters.').waitFor();
    await clearAdditional.click();
    await orderName.waitFor();
    assert(await query.inputValue() === 'shipping_address_id', 'Clearing kind must keep the search query');
    await catalog.getByRole('button', { name: 'Clear filters', exact: true }).click();
    assert(await query.inputValue() === '', 'Clear filters must also work with matching results');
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
    assert(await fitsViewport(), 'Tables must fit the phone viewport');
    await page.setViewportSize({ width: 320, height: 568 });
    assert(await fitsViewport(), 'Tables must fit a 320px phone');
    await search.click();
    await searchDialog.waitFor();
    await page.keyboard.press('Escape');
    await health.click();
    await panel.getByRole('button', { name: 'Close panel' }).click();
    await tools.click();
    await preview.waitFor();
    assert(await preview.evaluate(button => {
      const bounds = button.getBoundingClientRect();
      return bounds.left >= 0 && bounds.right <= window.innerWidth;
    }), 'Tools commands must fit a 320px phone');
    await page.keyboard.press('Escape');
    await view('Schema').click();
    await orders.waitFor();
    await view('Areas').click();
    await canvas.locator('#cards').getByText('Orders and payments', { exact: true }).waitFor();

    await page.setViewportSize({ width: 1440, height: 900 });
    await view('Tables').click();
    await tools.click();
    await preview.click();
    await panel.getByLabel('Draft SQL').fill('ALTER TABLE orders ADD COLUMN catalog_note text;');
    await panel.getByRole('button', { name: 'Preview changes' }).click();
    await panel.getByText('catalog_note', { exact: true }).waitFor();
    await panel.getByRole('button', { name: 'Show Orders on the map' }).click();
    await orders.waitFor();
    assert(await panel.getByLabel('Draft SQL').inputValue() === 'ALTER TABLE orders ADD COLUMN catalog_note text;',
      'Showing preview evidence on the map should keep the SQL draft');

    assert(failures.length === 0, failures.join('\n'));
    return 'Passed: primary navigation, keyboard Tools, catalog search and filters, Schema drilldown, history and deep link, 320px phone, migration preview, console and network';
  } finally {
    page.off('pageerror', pageError);
    page.off('console', consoleError);
    page.off('requestfailed', requestError);
    page.off('response', httpError);
  }
}
