// The mode switch over a note in Notes First. With room for it, it is a row of
// buttons; in a narrow bar the same choice is one drop-down, so the name fits.
export const noteMode = (page) => page.locator('.toolbar')
  .locator('[data-testid="nf-mode"], [data-testid="nf-mode-select"]').filter({ visible: true });

export async function chooseMode(page, label) {
  const control = noteMode(page);
  await control.waitFor();
  if (await control.getAttribute('data-testid') === 'nf-mode-select') await control.selectOption({ label });
  else await control.getByRole('button', { name: label, exact: true }).click();
}
