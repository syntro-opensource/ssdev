/* eslint-env node */
// Resolved through NODE_PATH inside the agent image.
// eslint-disable-next-line import/no-unresolved
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setContent('<title>ssdev smoke</title>');
  if (await page.title() !== 'ssdev smoke') throw new Error('Chromium did not render the smoke page');
  await browser.close();
})().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
