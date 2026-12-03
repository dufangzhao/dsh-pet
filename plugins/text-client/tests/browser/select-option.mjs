import assert from 'node:assert/strict';

export async function selectOptions(combobox) {
  const id = await combobox.getAttribute('aria-controls');
  assert.ok(id, 'combobox must identify its listbox');
  return combobox
    .page()
    .locator(`[role="listbox"][id=${JSON.stringify(id)}]`)
    .getByRole('option');
}

export async function pickOption(combobox, value) {
  if ((await combobox.getAttribute('aria-expanded')) !== 'true') await combobox.click();
  const options = await selectOptions(combobox);
  await options.and(combobox.page().locator(`[data-value=${JSON.stringify(value)}]`)).click();
  assert.equal(await combobox.getAttribute('data-value'), value);
}
