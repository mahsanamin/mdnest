import { expect } from '@playwright/test';

// Type a name in the app's own name dialog (new note, folder, drawing, task
// list, chat, or a rename), press Enter, and wait for the dialog to go.
export async function answerName(page, name) {
  const dialog = page.getByTestId('name-dialog');
  await dialog.locator('input').fill(name);
  await dialog.locator('input').press('Enter');
  await expect(dialog).toHaveCount(0, { timeout: 20_000 });
}
