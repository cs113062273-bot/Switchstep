// Captures what a reviewer must look at for every station in the list: the
// default journey, then each outage replay chapter (approach, outage,
// reroute, backup) for the elevator the Replay button fails. Full
// screenshots go to the output folder with review.json; make a contact sheet
// per station and look at every one.
//
// node scripts/review-capture.mjs <outDir> [baseUrl] [stationIds, comma-separated]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const out = process.argv[2];
const base = process.argv[3] || 'http://127.0.0.1:4173/';
const only = process.argv[4] ? new Set(process.argv[4].split(',')) : null;
mkdirSync(out, { recursive: true });
const { stations } = JSON.parse(readFileSync(new URL('../public/data/mbta.json', import.meta.url), 'utf8'));
const listed = stations.filter(station => station.lifts.length && (!only || only.has(station.id)));
const browser = await chromium.launch();
// A fresh page per station: one page reused for 40+ stations stalls.
let page;
let errors = [];
const freshPage = async () => {
  await page?.close().catch(() => {});
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(90_000);
  page.on('pageerror', error => errors.push(error.message));
};
// What the in-scene story/result card covers: DOM labels under its box, and a
// clip of the scene beneath it with the card hidden (checked for route colours).
const underStory = async file => {
  const story = page.locator('#scene-story');
  if (!(await story.isVisible().catch(() => false))) return null;
  const box = await story.boundingBox();
  const labels = await page.evaluate(() => {
    const card = document.getElementById('scene-story').getBoundingClientRect();
    return [...document.querySelectorAll('#station-scene *')].filter(node => node.id !== 'scene-story' && !node.closest('#scene-story')
      && node.children.length === 0 && node.textContent.trim() && getComputedStyle(node).visibility !== 'hidden' && node.offsetParent).filter(node => {
      const r = node.getBoundingClientRect();
      return r.width && r.left < card.right && r.right > card.left && r.top < card.bottom && r.bottom > card.top;
    }).map(node => node.textContent.trim().slice(0, 40));
  });
  await story.evaluate(node => { node.style.visibility = 'hidden'; });
  await page.screenshot({ path: `${out}/${file}`, clip: box });
  await story.evaluate(node => { node.style.visibility = ''; });
  return { box, labels, under: file };
};

const settle = async () => {
  await page.locator('#workspace[aria-busy="false"]').waitFor();
  await page.waitForTimeout(1200);
};
const open = async hash => {
  await page.goto('about:blank');
  await page.goto(`${base}#${new URLSearchParams(hash)}`);
  await settle();
};
const text = selector => page.locator(selector).first().innerText().then(value => value.replace(/\s+/g, ' ').trim()).catch(() => '');

const rows = [];
for (const station of listed) {
  let row;
  for (let attempt = 0; attempt < 2; attempt++) {
  errors = [];
  await freshPage();
  row = { id: station.id, name: station.name, shots: [] };
  try {
    await open({ station: station.id });
    row.from = await text('#journey-from');
    row.to = await text('#journey-to');
    await page.screenshot({ path: `${out}/${station.id}-0-default.png` });
    row.shots.push({ file: `${station.id}-0-default.png`, label: 'Default', summary: await text('#summary'), story: await underStory(`${station.id}-0-default-under.png`) });
    // The elevator the product's own "Simulate elevator failure" button fails.
    const failure = await page.locator('[data-select-replay]').first().getAttribute('data-select-replay', { timeout: 2000 }).catch(() => null);
    const from = await page.locator('#route-from').inputValue();
    const to = await page.locator('#route-to').inputValue();
    row.failure = failure;
    if (failure) {
      await open({ station: station.id, from, to, failure });
      if (!(await page.locator('[data-replay-step]').first().isVisible().catch(() => false))) {
        // No replay for this outage: the failure view itself is what to review.
        await page.screenshot({ path: `${out}/${station.id}-1-failure.png` });
        row.shots.push({ file: `${station.id}-1-failure.png`, label: 'Failure (no replay)', summary: await text('#summary'), story: await underStory(`${station.id}-1-failure-under.png`) });
      } else {
      for (const [index, phase] of ['approach', 'outage', 'detour', 'backup'].entries()) {
        const step = page.locator(`[data-replay-step="${phase}"]`);
        if (!(await step.isVisible().catch(() => false))) {
          row.shots.push({ label: phase, missing: 'chapter button not visible' });
          continue;
        }
        await step.click();
        await page.waitForTimeout(1500);
        const file = `${station.id}-${index + 1}-${phase}.png`;
        await page.screenshot({ path: `${out}/${file}` });
        row.shots.push({ file, label: phase, summary: await text('#summary'), story: await underStory(`${station.id}-${index + 1}-${phase}-under.png`) });
      }
      // The result card the replay ends on: resume from the last chapter.
      await page.locator('[data-replay]:visible').first().click().catch(() => {});
      if (await page.locator('#scene-story.result').waitFor({ timeout: 20_000 }).then(() => true).catch(() => false)) {
        await page.waitForTimeout(600);
        await page.screenshot({ path: `${out}/${station.id}-5-result.png` });
        row.shots.push({ file: `${station.id}-5-result.png`, label: 'result', summary: await text('#summary'), story: await underStory(`${station.id}-5-result-under.png`) });
      } else row.shots.push({ label: 'result', missing: 'result card did not appear' });
      }
    }
  } catch (error) {
    row.error = error.message.split('\n')[0];
  }
  if (!row.error) break;
  }
  row.errors = errors;
  rows.push(row);
  console.log(`${station.name}: ${row.shots.length} shots${row.failure ? '' : ' (no elevator on default route)'}${row.error ? ' ERROR ' + row.error : ''}${errors.length ? ' JS ' + errors.join('; ') : ''}`);
}
writeFileSync(`${out}/review.json`, JSON.stringify(rows, null, 2));
await browser.close();
