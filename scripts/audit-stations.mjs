// Opens every station in the built app, once with its default journey and,
// when that journey rides an elevator, once with that elevator failing.
// Records what a reviewer would check by eye: whether the 3D model rendered,
// overlapping or clipped labels, the legend, and the summary heading.
// Screenshots go to the output folder; scripts/audit-pixels.py then checks
// that every route in the legend is actually visible.
//
// node scripts/audit-stations.mjs [outDir] [baseUrl] [stationIndexes, e.g. 3,41]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const out = process.argv[2] || 'audit';
const base = process.argv[3] || 'http://127.0.0.1:4173/';
const only = process.argv[4] ? new Set(process.argv[4].split(',').map(Number)) : null;
mkdirSync(out, { recursive: true });
const { stations } = JSON.parse(readFileSync(new URL('../public/data/mbta.json', import.meta.url), 'utf8'));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(90_000);
let errors = [];
page.on('pageerror', error => errors.push(error.message));
page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });

async function open(hash) {
  await page.goto('about:blank');
  await page.goto(`${base}#${new URLSearchParams(hash)}`);
  await page.locator('#workspace[aria-busy="false"]').waitFor();
  await page.waitForFunction(() => !document.querySelector('#reset-camera').disabled || !document.querySelector('#route-schematic').hidden
    || !document.querySelector('#chart').hidden || document.querySelector('#scene-empty:not([hidden])')?.textContent.trim() !== 'Opening the station model…');
  await page.waitForTimeout(900);
}

function inspect() {
  return page.evaluate(() => {
    const visible = element => element && !element.hidden && element.offsetParent !== null && getComputedStyle(element).visibility !== 'hidden';
    const stage = document.querySelector('#station-scene').getBoundingClientRect();
    const markers = [...document.querySelectorAll('#scene-pins .model-marker')].filter(visible)
      .map(element => ({ text: element.textContent.trim(), className: element.className, box: element.getBoundingClientRect() }));
    const overlaps = [];
    for (let i = 0; i < markers.length; i++) for (let j = i + 1; j < markers.length; j++) {
      const a = markers[i].box, b = markers[j].box;
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w > 0 && h > 0 && w * h > .35 * Math.min(a.width * a.height, b.width * b.height)) overlaps.push(`${markers[i].text} / ${markers[j].text}`);
    }
    const clipped = markers.filter(({ box }) => box.left < stage.left - 2 || box.right > stage.right + 2 || box.top < stage.top - 2 || box.bottom > stage.bottom + 2)
      .map(item => item.text);
    const empty = document.querySelector('#scene-empty');
    return {
      mode: visible(document.querySelector('#scene-stage canvas')) && !visible(empty) ? '3d'
        : visible(document.querySelector('#route-schematic')) ? 'diagram' : visible(empty) ? `empty: ${empty.textContent.trim()}` : 'other',
      from: document.querySelector('#route-from').selectedOptions[0]?.textContent.trim(),
      to: document.querySelector('#route-to').selectedOptions[0]?.textContent.trim(),
      fromId: document.querySelector('#route-from').value, toId: document.querySelector('#route-to').value,
      legend: [...document.querySelectorAll('#legend .legend-item')].map(item => `${item.className.replace('legend-item', '').trim()}:${item.textContent.trim()}`),
      footer: document.querySelector('#legend .legend-footer')?.textContent.trim(),
      summary: document.querySelector('#summary h2')?.textContent.replace(/\s+/g, ' ').trim(),
      endpoints: markers.filter(item => item.className.includes('endpoint-marker')).map(item => item.text),
      overlaps, clipped,
      stage: { x: stage.x, y: stage.y, width: stage.width, height: stage.height }
    };
  });
}

const rows = [];
for (const [index, station] of stations.entries()) {
  if (only && !only.has(index)) continue;
  for (const state of ['default', 'failure']) {
    errors = [];
    const row = { index, id: station.id, name: station.name, state };
    try {
      if (state === 'default') await open({ station: station.id });
      else {
        const prior = rows.at(-1);
        if (!prior?.failureEdge) break;
        await open({ station: station.id, from: prior.fromId, to: prior.toId, failure: prior.failureEdge });
      }
      Object.assign(row, await inspect());
      const file = `${String(index).padStart(2, '0')}-${state}.png`;
      await page.locator('#station-scene, #route-schematic').filter({ visible: true }).first().screenshot({ path: `${out}/${file}` });
      row.shot = file;
      if (state === 'default') {
        await page.locator('[data-scene="time"]').click();
        await page.waitForTimeout(300);
        row.failureEdge = await page.locator('.chart-pin').first().getAttribute('data-failure', { timeout: 1500 }).catch(() => null);
        await page.locator('[data-scene="model"]').click();
      }
    } catch (error) {
      row.error = error.message.split('\n')[0];
    }
    row.errors = errors;
    rows.push(row);
    const flags = [row.mode !== '3d' && row.mode, row.overlaps?.length && `overlap ${row.overlaps.join('; ')}`,
      row.clipped?.length && `clipped ${row.clipped.join('; ')}`, row.error, errors.length && `errors ${errors.join('; ')}`].filter(Boolean);
    console.log(`${row.shot || '--'} ${station.name} [${state}] ${row.summary || ''} ${flags.length ? '⚠ ' + flags.join(' | ') : ''}`);
  }
}
writeFileSync(`${out}/audit.json`, JSON.stringify(rows, null, 2));
await browser.close();
