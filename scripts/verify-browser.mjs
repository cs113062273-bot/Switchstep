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
    const replay = page.getByRole('button', { name: 'Replay elevator failure', exact: true });
    await replay.waitFor();
    assert.match(await page.locator('#summary h2').innerText(), /9m 38s/);
    assert.match(await page.locator('#summary .comparison').innerText(), /16m 44s[\s\S]*7m 06s/);
    const workspace = await page.locator('#workspace').boundingBox();
    const scene = await page.locator('.profile').boundingBox();
    const sceneShare = scene.width * scene.height / (workspace.width * workspace.height);
    assert(sceneShare >= .55 && sceneShare <= .68, `Station pane occupies ${Math.round(sceneShare * 100)}% at ${width}`);
    assert((await replay.boundingBox()).y + (await replay.boundingBox()).height <= height);
    assert(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth));
    await capture(page, `workspace-${width}`);

    await replay.click();
    await page.getByRole('button', { name: 'Pause replay' }).click();
    await page.getByRole('button', { name: 'Resume replay' }).click();
    await page.getByText('Elevator unavailable', { exact: true }).waitFor();
    await page.getByText('Recovering from the landing', { exact: true }).waitFor();
    await page.getByText('Replay complete', { exact: true }).waitFor();
    if (width !== 1366) { await page.close(); continue; }

    const lift = page.locator('.shaft-marker').filter({ hasText: '#754' });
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
    await page.getByRole('button', { name: 'Copley data conflict' }).click();
    await page.getByRole('button', { name: 'Compare source records' }).click();
    assert.match(await page.locator('#evidence-view').innerText(), /#976[\s\S]*coecl-016/);
    await page.close();
  }
  assert.deepEqual(failures, []);
  console.log('Desktop workspace, replay, dependency lens, options, search, rail recovery and source conflict verified.');
} finally {
  await browser.close();
}
