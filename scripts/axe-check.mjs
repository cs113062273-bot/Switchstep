// Accessibility scan with axe-core (WCAG 2.0, 2.1 and 2.2 A and AA rules) of
// every view and dialog of the built app. Run after npm run build and
// npm run preview:  node scripts/axe-check.mjs [url]
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';

const base = process.argv[2] || 'http://127.0.0.1:4173/';
const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(30_000);
await page.goto(base);
await page.locator('#workspace[aria-busy="false"]').waitFor();
const nav = page.getByRole('navigation', { name: 'Journey workspace' });
const scan = async label => {
  await page.evaluate(axe);
  const result = await page.evaluate(options => window.axe.run(document, options), { runOnly: { type: 'tag', values: tags } });
  return { view: label, passes: result.passes.length, incomplete: result.incomplete.length,
    violations: result.violations.map(v => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length, targets: v.nodes.slice(0, 3).map(n => n.target.join(' ')) })) };
};
const report = [];
for (const tab of ['Station', 'Recovery', 'Risk analysis', 'Impact', 'Evidence']) {
  await nav.getByRole('button', { name: tab, exact: true }).click();
  await page.waitForTimeout(800);
  report.push(await scan(tab));
}
const dialogs = [['Elevators out now', '#open-today', '#today-dialog'], ['Agent runs', '#open-agent', '#agent-dialog'],
  ['Examples', '#open-examples', '#examples-dialog'], ['Tools', '#open-data', '#data-dialog']];
for (const [label, opener, dialog] of dialogs) {
  await page.locator(opener).click();
  await page.locator(dialog).waitFor();
  await page.waitForTimeout(2500);
  report.push(await scan(label));
  await page.keyboard.press('Escape');
}
await browser.close();
const total = report.reduce((sum, row) => sum + row.violations.reduce((n, v) => n + v.nodes, 0), 0);
writeFileSync(new URL('../docs/axe-report.json', import.meta.url), JSON.stringify({ axe: '4.14.1', tags, viewport: '1440x900', report }, null, 1) + '\n');
for (const row of report) console.log(`${row.view}: ${row.violations.length ? row.violations.map(v => `${v.id} (${v.impact}, ${v.nodes})`).join(', ') : 'no violations'} · ${row.passes} rules pass`);
console.log(total ? `${total} violating elements` : 'No WCAG A/AA violations found by axe.');
