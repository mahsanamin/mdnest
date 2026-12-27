// serverHas: is a feature on, asked of the server. A test that skips when a
// feature is off must not look for the button instead: right after sign-in the
// button is often not drawn yet, so the test skipped itself on every run.
export async function serverHas(page, key) {
  const config = await page.evaluate(async () => (await fetch('/api/config')).json());
  return !!config[key];
}
