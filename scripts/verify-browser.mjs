import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const base = process.argv[2] || 'http://127.0.0.1:4173/';
const screenshots = new URL('../artifacts/', import.meta.url);
await mkdir(screenshots, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.SWITCHSTEP_CHROMIUM,
  args: ['--enable-unsafe-swiftshader']
});
const failures = [];
const capture = (page, name) => page.screenshot({ path: fileURLToPath(new URL(`${name}.png`, screenshots)) });

try {
  for (const [width, height] of [[1366, 768], [1440, 900], [1920, 1080]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    page.on('pageerror', error => failures.push(error.message));
    page.on('response', response => {
      if (response.status() >= 400) failures.push(`${response.status()} ${response.url()}`);
    });
    await page.goto(base);
    await page.locator('#workspace[aria-busy="false"]').waitFor();
    await page.locator('#scene-stage canvas').waitFor();
    const finishes = await page.locator('.level-marker[data-finish]').evaluateAll(labels => labels.map(label => label.dataset.finish).sort());
    assert.deepEqual(finishes, ['mezzanine', 'street', 'terminal']);
    assert.equal(await page.locator('#scene-stage').getAttribute('data-architecture'), 'cutaway');
    assert(await page.locator('#floor-tools #floor-focus').isVisible());
    assert(await page.locator('#scene-toolbar #pan-camera').isVisible());
    const replay = page.getByRole('button', { name: 'Replay elevator failure', exact: true });
    await replay.waitFor();
    assert.match(await page.locator('#summary h2').innerText(), /9m 38s/);
    assert.match(await page.locator('#summary .comparison').innerText(), /16m 44s[\s\S]*7m 06s/);
    const workspace = await page.locator('#workspace').boundingBox();
    const scene = await page.locator('.profile').boundingBox();
    const stage = await page.locator('#compare-view').boundingBox();
    const header = await page.locator('.station-heading').boundingBox();
    const sidebar = await page.locator('.sidebar').boundingBox();
    const sceneShare = scene.width * scene.height / (workspace.width * workspace.height);
    assert(sceneShare >= .77 && sceneShare <= .89, `Station pane occupies ${Math.round(sceneShare * 100)}% at ${width}`);
    assert(sidebar.width <= 252 && header.height <= 52);
    assert(stage.y - scene.y <= 54, 'Station, journey and controls fit in one header row');
    assert.equal(await page.locator('.topbar #cases button:visible').count(), 6);
    for (const control of ['#cases', '#pan-camera', '#reset-camera', '#floor-focus', '#expand-view', '[data-scene="time"]']) {
      const box = await page.locator(control).boundingBox();
      assert(box && box.y + box.height <= stage.y, `${control} is directly visible above the scene`);
    }
    assert((await replay.boundingBox()).y + (await replay.boundingBox()).height <= height);
    assert(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth));
    await capture(page, `workspace-${width}`);

    await replay.click();
    await page.getByText('Original route approaches elevator #754', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Pause replay' }).click();
    await page.getByRole('button', { name: 'Resume replay' }).click();
    await page.getByText('Elevator unavailable', { exact: true }).waitFor();
    await page.getByText('Turn back and reroute', { exact: true }).waitFor();
    await page.getByText('Backup from the start', { exact: true }).waitFor();
    await page.getByText('Replay complete', { exact: true }).waitFor();
    if (width !== 1366) { await page.close(); continue; }

    for (const phase of ['approach', 'outage', 'detour', 'backup']) {
      await page.locator(`[data-replay-step="${phase}"]`).click();
      assert.equal(await page.locator('#replay-board').getAttribute('data-phase'), phase);
      const failed = await page.locator('.shaft-marker').filter({ hasText: '#754' }).evaluate(button => button.classList.contains('failed'));
      assert.equal(failed, phase !== 'approach');
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await capture(page, `replay-${phase}`);
    }
    assert(await page.locator('#replay-dock #replay-board').isVisible());
    await page.getByRole('button', { name: 'Enlarge view' }).click();
    assert(await page.locator('#replay-host #replay-board').isVisible());
    await page.locator('[data-replay-step="outage"]').click();
    await page.keyboard.press('Escape');
    await page.locator('#replay-dock #replay-board').waitFor();
    await page.getByRole('button', { name: 'Restart', exact: true }).click();
    const stationPlaybackCleared = await page.getByRole('button', { name: 'Downtown Crossing', exact: true }).evaluate(button => {
      button.click();
      return document.getElementById('replay-board').hidden && !document.querySelector('#scene-pins .model-marker');
    });
    assert(stationPlaybackCleared, 'The old scene and replay stop synchronously when the station changes');
    await page.locator('#workspace[aria-busy="false"]').waitFor();
    assert(await page.locator('#replay-board').isHidden());
    await page.getByRole('button', { name: 'South Station', exact: true }).click();
    await page.locator('#workspace[aria-busy="false"]').waitFor();

    const lift = page.locator('.shaft-marker').filter({ hasText: '#754' });
    const canvas = page.locator('#scene-stage canvas');
    const docked = await canvas.boundingBox();
    await page.getByRole('button', { name: 'Enlarge view' }).click();
    await page.locator('#scene-dialog[open] #scene-stage canvas').waitFor();
    await page.waitForFunction(() => document.querySelector('#scene-stage canvas').getBoundingClientRect().width > innerWidth * .95);
    const enlarged = await canvas.boundingBox();
    assert(enlarged.width > docked.width && enlarged.height > docked.height);
    await capture(page, 'station-enlarged');

    await page.getByRole('button', { name: 'Pan', exact: true }).click();
    const beforePan = await lift.boundingBox();
    const dragX = enlarged.x + enlarged.width * .35;
    const dragY = enlarged.y + enlarged.height * .18;
    await page.mouse.move(dragX, dragY);
    await page.mouse.down();
    await page.mouse.move(dragX + 90, dragY + 45, { steps: 6 });
    await page.mouse.up();
    const afterPan = await lift.boundingBox();
    assert(Math.abs(afterPan.x - beforePan.x - 90) < 6 && Math.abs(afterPan.y - beforePan.y - 45) < 6);
    await page.locator('#floor-focus').selectOption('0');
    const streetLevel = await page.locator('.level-marker[data-finish]').evaluateAll(labels => labels.map(label => label.dataset.finish).sort());
    assert.deepEqual(streetLevel, ['platform', 'street']);
    await page.getByRole('button', { name: 'Fit station' }).click();
    assert.equal(await page.locator('#floor-focus').inputValue(), '');
    const fitted = await lift.boundingBox();
    assert(Math.abs(fitted.x - beforePan.x) < 6 && Math.abs(fitted.y - beforePan.y) < 6);
    await page.keyboard.press('Escape');
    await page.locator('#workspace #scene-workspace').waitFor();
    await page.getByRole('button', { name: 'Pan', exact: true }).click();

    await lift.click();
    assert.match(await page.locator('#lift-peek').innerText(), /2 dependent pathways/);
    await capture(page, 'dependency-lens');
    await page.getByRole('button', { name: 'Inspect graph links' }).click();
    assert.match(await page.locator('#lift-view').innerText(), /sstat-1850/);
    await page.getByRole('button', { name: 'Close details' }).click();
    await page.getByRole('button', { name: 'Exploded', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: 'Stacked' }).getAttribute('aria-pressed'), 'false');
    await page.locator('#floor-focus').selectOption({ index: 1 });
    await page.locator('#floor-focus').selectOption('');
    await page.getByRole('button', { name: 'Elapsed time', exact: true }).click();
    await page.locator('#profile-canvas').waitFor();
    await page.getByRole('button', { name: '3D station', exact: true }).click();
    await page.getByRole('button', { name: 'Compare risk' }).click();
    assert.match(await page.locator('.frontier-table').innerText(), /19s/);
    await page.getByRole('button', { name: 'Use 19s' }).click();
    await page.locator('#workspace[aria-busy="false"]').waitFor();
    await page.getByRole('button', { name: 'View options' }).click();
    assert.match(await page.locator('#options-view').innerText(), /Station reroute/);
    await page.getByRole('button', { name: 'Close details' }).click();
    await page.getByRole('button', { name: 'Configure' }).click();
    await page.getByRole('button', { name: 'Close configuration' }).click();
    await page.getByRole('button', { name: 'Find station' }).click();
    await page.getByRole('searchbox').fill('downtown crossing');
    await page.locator('#find-results').getByText('Downtown Crossing', { exact: true }).first().waitFor();
    await page.getByRole('button', { name: 'Close station search' }).click();

    await page.getByRole('button', { name: 'Revere Beach rail detour' }).click();
    await page.locator('.rail-map').waitFor();
    assert.match(await page.locator('.rail-map').innerText(), /Revere Beach[\s\S]*Wonderland[\s\S]*Revere Beach/);
    await page.getByRole('button', { name: 'Trace rides' }).click();
    await capture(page, 'revere-rail-recovery');
    const railPlaybackCleared = await page.getByRole('button', { name: 'Copley data conflict' }).evaluate(button => {
      const [running] = document.querySelector('.rail-wire i').getAnimations();
      button.click();
      return running?.playState === 'idle' && !document.querySelector('.rail-wire');
    });
    assert(railPlaybackCleared, 'Changing maps cancels the running rail animation and removes its diagram');
    await page.getByRole('button', { name: 'Compare source records' }).click();
    assert.match(await page.locator('#evidence-view').innerText(), /#976[\s\S]*coecl-016/);
    await page.close();
  }
  const compact = await browser.newPage({ viewport: { width: 880, height: 620 }, reducedMotion: 'reduce' });
  await compact.goto(base);
  await compact.locator('#workspace[aria-busy="false"]').waitFor();
  await compact.locator('#scene-stage canvas').waitFor();
  assert(await compact.evaluate(() => document.documentElement.scrollWidth === innerWidth));
  const stage = await compact.locator('#compare-view').boundingBox();
  const cases = await compact.locator('#cases').boundingBox();
  assert(cases.y + cases.height <= stage.y);
  await compact.getByRole('button', { name: 'Play outage replay' }).click();
  assert(await compact.locator('#replay-host #replay-board').isVisible());
  await compact.locator('[data-replay-step="outage"]').click();
  assert.equal(await compact.locator('#replay-board').getAttribute('data-phase'), 'outage');
  await compact.close();
  assert.deepEqual(failures, []);
  console.log('Desktop workspace, enlarge, pan, fit, replay, dependency lens, options, search, rail recovery and source conflict verified.');
} finally {
  await browser.close();
}
