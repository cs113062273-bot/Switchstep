import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const base = process.argv[2] || 'http://127.0.0.1:4173/';
const screenshots = new URL('../artifacts/ui-round-seven/', import.meta.url);
await mkdir(screenshots, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.SWITCHSTEP_CHROMIUM,
  args: ['--enable-unsafe-swiftshader']
});
const failures = [];
const tabs = ['Station', 'Recovery', 'Risk analysis', 'Impact', 'Evidence'];
const cases = [
  ['Surprise elevator failure', 'South Station'], ['Station reroute', 'Downtown Crossing'],
  ['Multiple elevator closures', 'Government Center'], ['Historical elevator outage', 'South Station'],
  ['Rail turnback recovery', 'Revere Beach'], ['Conflicting accessibility records', 'Copley']
];

function watch(page) {
  page.on('pageerror', error => failures.push(error.message));
  page.on('console', message => {
    if (message.text().includes('Unable to render the station model')) failures.push(message.text());
  });
  page.on('response', response => {
    if (response.status() >= 400) failures.push(`${response.status()} ${response.url()}`);
  });
}

function checkNear(actual, expected, message, tolerance = 3) {
  assert(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} versus ${expected}`);
}

try {
  for (const [width, height] of [[1366, 768], [1440, 900], [1920, 1080]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    page.setDefaultTimeout(12_000);
    watch(page);
    const nav = page.getByRole('navigation', { name: 'Journey workspace' });
    const go = label => nav.getByRole('button', { name: label, exact: true }).click();
    const activeTab = () => nav.locator('[aria-current="page"]').innerText();
    const examples = page.getByRole('button', { name: 'Examples', exact: true });
    const choose = async index => {
      await examples.click();
      await page.locator('#examples-dialog').getByRole('button', { name: new RegExp('^' + cases[index][0]) }).click();
      try {
        await ready();
        assert.equal(await page.locator('#station-title').innerText(), cases[index][1]);
      } catch (error) {
        throw new Error(`Could not open ${cases[index][0]}. Visible notice: ${await page.locator('#notice').textContent()}. Browser errors: ${failures.join(' · ')}`, { cause: error });
      }
    };
    const ready = () => page.locator('#workspace[aria-busy="false"]').waitFor();
    const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const shot = async (name, fullPage = false) => {
      await frame();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Horizontal overflow in ${name} at ${width}`);
      await page.screenshot({ path: fileURLToPath(new URL(`${width}-${name}.png`, screenshots)), fullPage });
    };
    const aside = page.locator('.sidebar');
    const canvas = page.locator('#scene-stage canvas');
    const lift = page.locator('.shaft-marker').filter({ hasText: '#754' });
    const pinPosition = async () => {
      const panel = await canvas.boundingBox();
      const pin = await lift.boundingBox();
      assert(panel && pin, 'Expected the mapped lift in the scene');
      return { x: pin.x - panel.x, y: pin.y - panel.y };
    };

    await page.goto(base);
    await ready();
    try {
      await canvas.waitFor();
    } catch (error) {
      const scene = await page.locator('#scene-empty').textContent();
      const notice = await page.locator('#notice').textContent();
      throw new Error(`Opening Station at ${width}×${height}: ${scene}. ${notice}. ${failures.join(' · ')}`, { cause: error });
    }
    assert.equal(await activeTab(), 'Station');
    assert.equal(await page.locator('#scene-stage').getAttribute('data-architecture'), 'cutaway');
    const finishes = await page.locator('.level-marker[data-finish]').evaluateAll(labels => labels.map(label => label.dataset.finish).sort());
    assert.deepEqual(finishes, ['mezzanine', 'street', 'terminal']);
    assert(await aside.isVisible());
    assert.match(await page.locator('#summary').innerText(), /9m 38s[\s\S]*16m 44s[\s\S]*7m 06s/);
    const replay = page.getByRole('button', { name: 'Replay elevator failure', exact: true });
    const chapterButtons = page.locator('#replay-steps');
    assert.equal(await chapterButtons.locator('button:visible').count(), 4);
    const chapterBox = await chapterButtons.boundingBox();
    const header = await page.locator('.journey-bar').boundingBox();
    const stage = await canvas.boundingBox();
    const workspace = await page.locator('#workspace').boundingBox();
    const canvasTop = (await page.locator('#scene-workspace').boundingBox()).y;
    const tools = await page.locator('#scene-toolbar').boundingBox();
    assert(header.height <= 65 && canvasTop - header.y - header.height < 18);
    assert(tools.y + tools.height <= stage.y + 1);
    assert(stage.width >= workspace.width * .80 && stage.width <= workspace.width * .82);
    assert.equal(await nav.getByRole('button').count(), 5);
    assert.equal(await page.locator('[data-case]:visible').count(), 0);
    await shot('01-station');
    await examples.click();
    assert.equal(await page.locator('#examples-dialog [data-case]:visible').count(), 6);
    assert.match(await page.locator('#examples-dialog').innerText(), /Simulated disruptions[\s\S]*Recorded MBTA incidents[\s\S]*South Station · Nov 28 · #926/);
    await shot('00-examples');
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Pan', exact: true }).click();
    const beforePan = await pinPosition();
    await canvas.press('ArrowRight');
    const afterPan = await pinPosition();
    assert(Math.abs(beforePan.x - afterPan.x) > 15);
    await lift.click();
    assert.match(await page.locator('#lift-peek').innerText(), /2 dependent pathways/);
    checkNear((await pinPosition()).x, afterPan.x, 'Selecting a lift keeps the panned camera');
    await replay.click();
    await page.getByRole('button', { name: 'Pause replay' }).click();
    await page.locator('[data-replay-step="detour"]').click();
    checkNear((await chapterButtons.boundingBox()).y, chapterBox.y, 'Replay keeps the chapter controls in place');
    checkNear((await pinPosition()).x, afterPan.x, 'Replay keeps the camera');
    await shot('02-replay');

    await go('Recovery');
    assert(await aside.isHidden());
    assert(await page.locator('#compare-view').isHidden());
    assert.match(await page.locator('#options-view').innerText(), /Station reroute[\s\S]*16m 44s[\s\S]*Total from original departure[\s\S]*Elapsed before closure[\s\S]*4m 49s[\s\S]*Remaining from landing[\s\S]*11m 55s[\s\S]*Remaining walk[\s\S]*10m 25s[\s\S]*Remaining lifts/);
    assert(await page.locator('#analysis-workspace').evaluate(pane => pane.scrollHeight === pane.clientHeight));
    if (height === 768) assert(await page.evaluate(() => document.documentElement.scrollHeight > innerHeight));
    const analysis = await page.locator('#analysis-workspace').boundingBox();
    assert(analysis.width > width * .91);
    await shot('03-recovery', true);
    await page.locator('[data-step="0"]').click();
    assert(await page.locator('#compare-view').isHidden());
    await page.getByRole('button', { name: 'Show 3D', exact: true }).click();
    assert(await page.locator('#scene-stage').getAttribute('data-selected-leg'));
    const dock = await page.locator('#compare-view').boundingBox();
    assert(dock.width > width * .64);
    assert.equal(await page.locator('#route-preview-slot #compare-view').count(), 1);
    await page.getByRole('button', { name: 'Focus selection' }).click();
    await page.locator('[data-step="1"]').click();
    assert.equal(await activeTab(), 'Recovery');
    await shot('04-recovery-preview');

    await go('Risk analysis');
    assert(await aside.isHidden() && await page.locator('#compare-view').isHidden());
    assert.match(await page.locator('.risk-selection').innerText(), /19s[\s\S]*9m 38s/);
    await page.locator('.frontier-point[data-risk="0"]').click();
    assert.match(await page.locator('.risk-selection').innerText(), /Fastest/);
    const preview = page.locator('.risk-selection');
    assert.match(await preview.innerText(), /Preview only/);
    assert.equal(await page.locator('#budget').inputValue(), '60');
    await go('Evidence');
    assert.match(await page.locator('.evidence-context').innerText(), /Risk route preview[\s\S]*#754/);
    await go('Risk analysis');
    if (width === 1366) {
      await page.getByRole('button', { name: 'Use this route', exact: true }).click();
      await ready();
      assert.match(await preview.innerText(), /In use for this journey/);
      assert.equal(await page.locator('#budget').inputValue(), '0');
      await page.locator('.frontier-point[data-risk="1"]').click();
      assert.match(await preview.innerText(), /Preview only/);
      await page.getByRole('button', { name: 'Use this route', exact: true }).click();
      await ready();
      assert.equal(await page.locator('#budget').inputValue(), '19');
      assert.match(await preview.innerText(), /In use for this journey/);
      await go('Evidence');
      assert.match(await page.locator('.evidence-context').innerText(), /Risk route in use[\s\S]*Route lift dependencies · None/);
      await go('Risk analysis');
    }
    await page.locator('.frontier-point[data-risk="1"]').click();
    assert.equal(await activeTab(), 'Risk analysis');
    await shot('05-risk');
    const journey = await page.locator('#journey').innerText();
    await page.locator('#journey-to').click();
    assert(await page.locator('#route-to').evaluate(select => document.activeElement === select));
    await shot('06-journey');
    await page.getByRole('button', { name: 'Swap origin and destination' }).click();
    assert.equal(await page.locator('#journey').innerText(), journey);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.locator('#risk-budget').selectOption('120');
    await ready();
    await page.getByRole('button', { name: 'Tools', exact: true }).click();
    assert.equal(await page.locator('#budget').inputValue(), '120');
    await shot('06-tools');
    await page.keyboard.press('Escape');
    assert.equal(await activeTab(), 'Risk analysis');
    assert.equal(await page.locator('#journey').innerText(), journey);
    assert.equal(await page.locator('.frontier-point[data-risk="1"]').getAttribute('aria-pressed'), 'true');

    await page.locator('#station-picker').click();
    const search = page.getByRole('combobox', { name: 'Search stations and access points' });
    assert(await search.evaluate(input => input === document.activeElement));
    assert(await page.getByRole('group', { name: 'Suggested stations' }).isVisible());
    assert.equal(await search.getAttribute('aria-activedescendant'), null);
    await search.fill('Aquarium');
    await page.getByText(/^\d+ matches?$/).waitFor();
    assert(await page.locator('#find-results mark').first().isVisible());
    const initialHit = await search.getAttribute('aria-activedescendant');
    await search.press('ArrowDown');
    assert.notEqual(await search.getAttribute('aria-activedescendant'), initialHit);
    await search.press('ArrowUp');
    assert.equal(await search.getAttribute('aria-activedescendant'), initialHit);
    await shot('07-search');
    await page.getByRole('option', { name: 'Aquarium Open station', exact: true }).click();
    await ready();
    assert.equal(await page.locator('#station-title').innerText(), 'Aquarium');
    assert.equal(await activeTab(), 'Risk analysis');
    assert.match(await page.locator('.risk-selection').innerText(), /Only mapped route[\s\S]*2m 48s[\s\S]*No path/);
    assert.equal(await page.locator('.frontier-chart:visible').count(), 0);
    await shot('08-aquarium-risk');
    await go('Station');
    await page.locator('#route-schematic').waitFor();
    assert.match(await page.locator('#route-schematic').innerText(), /2m 48s[\s\S]*#915[\s\S]*#914[\s\S]*Bowdoin/);
    assert(await page.locator('#camera-tools').isHidden());
    assert(await page.locator('#floor-tools').isHidden());
    await shot('08-aquarium-route');
    await go('Risk analysis');
    await page.getByRole('button', { name: 'Show 3D', exact: true }).click();
    assert.match(await page.locator('#scene-empty').innerText(), /geometry is incomplete/);
    await page.getByRole('button', { name: 'Hide 3D', exact: true }).click();
    await go('Recovery');
    assert.match(await page.locator('[data-option="1"]').innerText(), /Street connection unknown[\s\S]*Walk/);
    await page.locator('[data-option="1"]').click();
    assert.match(await page.locator('.selected-recovery').innerText(), /Mapped portion only[\s\S]*Street connection time unknown/);
    assert.doesNotMatch(await page.locator('.selected-recovery').innerText(), /Total from original departure/);
    await shot('09-aquarium-recovery', true);
    await go('Evidence');
    assert.match(await page.locator('.evidence-context').innerText(), /Recovery · Alternate entrance[\s\S]*Waterfront and New England Aquarium/);
    await go('Impact');
    await page.locator('[data-impact-lift="915"]').click();
    assert.match(await page.locator('#impact-view').innerText(), /State St \(South\)/);
    assert(await page.locator('.connectivity-matrix td.matrix-lost').count() > 0);
    await shot('10-aquarium-impact', true);
    await go('Evidence');
    await page.locator('#evidence-view [data-dependency-leg]').first().click();
    assert.equal(await page.locator('#evidence-view [data-dependency-leg]').first().getAttribute('aria-pressed'), 'true');
    await page.locator('#evidence-view details').last().locator('summary').click();
    assert.equal(await activeTab(), 'Evidence');
    await shot('11-aquarium-evidence');

    await page.locator('#station-picker').click();
    await search.fill('State St');
    await page.getByText(/^\d+ matches?$/).waitFor();
    const entrance = page.getByRole('option', { name: /State St \(South\) Aquarium Start here/ });
    await entrance.waitFor();
    const entranceId = await entrance.getAttribute('id');
    for (let i = 0; i < 30 && await search.getAttribute('aria-activedescendant') !== entranceId; i++) {
      await search.press('ArrowDown');
    }
    assert.equal(await search.getAttribute('aria-activedescendant'), entranceId);
    await search.press('Enter');
    await ready();
    assert.equal(await activeTab(), 'Evidence');
    assert.match(await page.locator('#journey-from').innerText(), /^State St \(South\)/);

    const currentTab = await activeTab();
    await choose(4);
    assert.equal(await activeTab(), currentTab);
    await go('Recovery');
    assert.match(await page.locator('.directional-map').innerText(), /Revere Beach[\s\S]*Wonderland[\s\S]*Revere Beach[\s\S]*#884/);
    const rail = page.locator('#rail-view');
    const railBox = await rail.boundingBox();
    await page.getByRole('button', { name: 'Trace journey' }).click();
    const running = await rail.locator('.rail-out').evaluateHandle(node => node.getAnimations()[0]);
    await page.getByRole('button', { name: 'Pause trace' }).click();
    assert.equal(await running.evaluate(animation => animation.playState), 'paused');
    checkNear((await rail.boundingBox()).height, railBox.height, 'Rail trace preserves layout');
    await page.getByRole('button', { name: 'Resume trace' }).click();
    await choose(5);
    assert.equal(await running.evaluate(animation => animation.playState), 'idle');
    await running.dispose();
    assert.equal(await activeTab(), 'Recovery');
    assert(await rail.isHidden());
    assert.match(await page.locator('#options-view').innerText(), /No mapped step-free recovery/);
    await go('Evidence');
    assert.equal(await page.locator('#evidence-view details[open]').count(), 0);
    assert.match(await page.locator('#evidence-view').innerText(), /#976[\s\S]*wheelchair_boarding = 2[\s\S]*coecl-016[\s\S]*coecl-017/);
    await shot('12-copley-evidence');
    await choose(4);
    assert.equal(await activeTab(), 'Evidence');
    await go('Recovery');
    assert(await page.getByRole('button', { name: 'Resume trace' }).isVisible());
    await choose(5);
    await choose(4);
    await shot('13-revere-rail', true);

    if (width === 1366) {
      for (let index = 0; index < cases.length; index++) {
        const before = await activeTab();
        await choose(index);
        assert.equal(await activeTab(), before);
        for (const tab of tabs) {
          await go(tab);
          assert.equal(await activeTab(), tab);
          assert.equal(await aside.isVisible(), tab === 'Station');
          assert(await page.locator('#workspace-loading').isHidden());
        }
      }
    }

    await go('Impact');
    await page.locator('#cases').evaluate(node => {
      for (const index of [4, 5, 0, 4, 2]) node.querySelector(`[data-case="${index}"]`).click();
    });
    await ready();
    assert.equal(await page.locator('#station-title').innerText(), 'Government Center');
    assert.equal(await activeTab(), 'Impact');
    await page.getByRole('button', { name: 'Tools', exact: true }).click();
    assert.equal(await page.locator('#budget').inputValue(), '60');
    await page.keyboard.press('Escape');

    await choose(0);
    assert.equal(await activeTab(), 'Impact');
    assert.equal(await page.locator('#budget').inputValue(), '120');
    if (width === 1366) {
      await choose(3);
      await page.locator('[data-impact-lift="926"]').click();
      assert(await page.locator('.connectivity-matrix td.matrix-restored').count() > 0);
      assert(await page.locator('.connectivity-matrix').evaluate(table => table.querySelectorAll('thead th').length > 2));
      assert.match(await page.locator('#outage-value').innerText(), /Archived notice · #926 · Nov 28/);
      assert(await page.getByRole('heading', { name: 'All directed endpoint pairs' }).isVisible());
      await shot('14-archived-matrix');
      await page.getByRole('button', { name: 'Platform → Exit', exact: true }).click();
      assert.equal(await page.locator('.connectivity-matrix thead th').first().innerText(), 'Platform');
      assert(await page.locator('.connectivity-matrix td.matrix-restored').count() > 0);
      await shot('15-exit-matrix');
      await page.getByRole('button', { name: 'Entrance → Platform', exact: true }).click();
      await page.getByRole('button', { name: 'Reopen #926', exact: true }).click();
      await ready();
      assert.doesNotMatch(await page.locator('#outage-value').innerText(), /Archived|926/);
      assert(await page.getByRole('button', { name: 'Close #926', exact: true }).isVisible());
      assert.equal(await page.locator('.connectivity-matrix td.matrix-restored').count(), 0);
      assert(await page.locator('.connectivity-matrix td.matrix-lost').count() > 0);
      await page.getByRole('button', { name: 'Close #926', exact: true }).click();
      await ready();
      assert.match(await page.locator('#outage-value').innerText(), /Simulated[\s\S]*926|lifts closed/);
      assert(await page.locator('.connectivity-matrix td.matrix-restored').count() > 0);
      await choose(0);
    }
    await go('Recovery');
    assert.equal(await page.locator('[data-step="1"]').getAttribute('aria-pressed'), 'true');
    assert(await page.getByRole('button', { name: 'Hide 3D', exact: true }).isVisible());
    await go('Station');
    await frame();
    assert.equal(await page.locator('#replay-board').getAttribute('data-phase'), 'detour');
    checkNear((await pinPosition()).x, afterPan.x, 'Returning to a case restores the station camera');
    assert(await page.locator('#lift-peek').isVisible());
    await page.getByRole('button', { name: 'Enlarge view' }).click();
    await page.locator('#scene-dialog[open] #scene-stage canvas').waitFor();
    assert(await page.locator('#replay-host #replay-board').isVisible());
    await page.keyboard.press('Escape');
    await page.locator('#workspace #scene-workspace').waitFor();
    await frame();
    checkNear((await pinPosition()).x, afterPan.x, 'Leaving enlarged view keeps the camera');
    assert.equal(await page.locator('#replay-board').getAttribute('data-phase'), 'detour');
    await page.locator('#floor-focus').selectOption('0');
    await go('Impact');
    await go('Station');
    assert.equal(await page.locator('#floor-focus').inputValue(), '0');
    await page.getByRole('button', { name: 'Elapsed time', exact: true }).click();
    await page.locator('#chart').waitFor();
    await frame();
    await choose(1);
    assert.equal(await activeTab(), 'Station');
    assert(await page.locator('#chart').isVisible());
    await choose(0);
    assert(await page.locator('#chart').isVisible());
    await page.getByRole('button', { name: '3D station', exact: true }).click();
    assert.equal(await page.locator('#floor-focus').inputValue(), '0');
    if (width === 1366) {
      await go('Impact');
      await choose(2);
      await page.locator('#open-outage').click();
      await shot('16-outage');
      await page.getByRole('button', { name: 'Reset closures' }).click();
      await page.getByRole('button', { name: 'Apply outage' }).click();
      await ready();
      assert.equal(await activeTab(), 'Impact');
      assert.equal(await page.locator('#outage-value').innerText(), 'No outages applied');
      const from = await page.locator('#journey-from').innerText();
      await page.getByRole('button', { name: 'Edit journey' }).click();
      await page.getByRole('button', { name: 'Swap origin and destination' }).click();
      await page.getByRole('button', { name: 'Apply journey' }).click();
      await ready();
      assert.equal(await activeTab(), 'Impact');
      assert.equal(await page.locator('#journey-to').innerText(), from);
      await choose(0);
      await choose(2);
      assert.equal(await page.locator('#outage-value').innerText(), 'No outages applied');
      assert.equal(await page.locator('#journey-to').innerText(), from);
      await examples.click();
      assert.match(await page.locator('[data-case="2"]').innerText(), /Resume/);
      await page.locator('[data-reset-case="2"]').click();
      await ready();
      assert.match(await page.locator('#outage-value').innerText(), /#720 \/ #721 closed/);
      assert.equal(await page.locator('#journey-from').innerText(), from);
      assert.equal(await activeTab(), 'Impact');
      await go('Station');
      await page.locator('#station-picker').click();
      await search.fill('Andrew');
      await page.getByRole('option', { name: 'Andrew Open station', exact: true }).click();
      await ready();
      await page.locator('#route-schematic').waitFor();
      assert.match(await page.locator('#route-schematic').innerText(), /2m 44s[\s\S]*Alewife/);
      await shot('17-andrew-route');
      await page.getByRole('button', { name: 'Replay elevator failure', exact: true }).click();
      await page.locator('[data-replay-step="outage"]').click();
      assert.match(await page.locator('#route-schematic').innerText(), /Elevator unavailable/);
      await shot('18-andrew-outage');
    }
    await page.close();
  }
  assert.deepEqual(failures, []);
  console.log('Verified three desktop viewports, all case/view combinations, Aquarium search, native page scroll, on-demand 3D, camera and replay continuity, rail trace, directed connectivity, independent settings and rapid selection.');
} finally {
  await browser.close();
}
