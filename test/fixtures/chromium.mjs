import { chromium } from 'playwright';

export function launchTestBrowser(t, options) {
  t.signal.throwIfAborted();
  const launch = chromium.launch({ headless: true, timeout: 15000, ...options });
  // The runner can time out while Playwright is launching or a page is evaluating.
  t.after(async () => {
    const browser = await launch.catch(() => null);
    await browser?.close();
  });
  return launch;
}
