import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const url = process.argv[2] || 'http://127.0.0.1:4173/';
const browser = await chromium.launch({
  executablePath: process.env.SWITCHSTEP_CHROMIUM,
  args: ['--enable-unsafe-swiftshader']
});
const titles = ['South Station', 'Downtown Crossing', 'Government Center', 'South Station', 'Revere Beach', 'Copley'];
const percentile = (numbers, fraction) => [...numbers].sort((a, b) => a - b)[Math.ceil(numbers.length * fraction) - 1];
const rounded = number => Math.round(number * 10) / 10;
const overview = samples => ({
  samples: samples.length, medianMs: rounded(percentile(samples, .5)),
  p95Ms: rounded(percentile(samples, .95)), maxMs: rounded(Math.max(...samples))
});

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    const trace = window.switchstepMeasurements = { requests: [], longTasks: [], clicks: [] };
    const original = Worker.prototype.postMessage;
    const listening = new WeakSet();
    Worker.prototype.postMessage = function (message, ...args) {
      if (!listening.has(this)) {
        listening.add(this);
        this.addEventListener('message', ({ data }) => trace.requests.push({ type: 'response', id: data.id, at: performance.now() }));
      }
      trace.requests.push({ type: message.cancel !== undefined ? 'cancel' : message.type, id: message.cancel ?? message.id,
        rail: Boolean(message.payload?.rail), at: performance.now() });
      return original.call(this, message, ...args);
    };
    document.addEventListener('click', event => {
      const node = event.target.closest('[data-case]');
      if (node) trace.clicks.push({ index: Number(node.dataset.case), at: performance.now() });
    }, true);
    if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
      new PerformanceObserver(list => {
        trace.longTasks.push(...list.getEntries().map(item => ({ at: item.startTime, ms: item.duration })));
      }).observe({ type: 'longtask', buffered: true });
    }
  });
  await page.goto(url);
  await page.locator('#cases [data-case="0"]').waitFor({ state: 'attached' });
  await page.locator('#workspace[aria-busy="false"]').waitFor();
  await page.locator('#analysis-nav [data-view="impact"]').click();

  const report = await page.evaluate(async titles => {
    const trace = window.switchstepMeasurements;
    const workspace = document.getElementById('workspace');
    const title = document.getElementById('station-title');
    const caseButton = index => document.querySelector(`[data-case="${index}"]`);
    const click = index => caseButton(index).click();
    const settle = (index, since) => new Promise((resolve, reject) => {
      let observer;
      const finish = () => {
        const chosen = document.querySelector(`[data-case="${index}"][aria-pressed="true"]`);
        if (workspace.getAttribute('aria-busy') !== 'false' || !chosen || title.textContent !== titles[index]) return;
        clearTimeout(timeout);
        observer.disconnect();
        resolve(performance.now() - since);
      };
      const timeout = setTimeout(() => {
        observer.disconnect();
        reject(new Error(`Case ${index} did not settle`));
      }, 10_000);
      observer = new MutationObserver(finish);
      observer.observe(workspace, { attributes: true, attributeFilter: ['aria-busy'] });
      finish();
    });
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const verifyTab = () => document.querySelector('#analysis-nav [aria-current="page"]')?.dataset.view === 'impact';

    const begin = performance.now();
    click(4);
    // Let the first scheduled request reach the worker while the network is cold.
    const coldDeadline = begin + 3000;
    while (!trace.requests.some(request => request.rail && request.at >= begin)) {
      if (performance.now() >= coldDeadline) throw new Error('The cold timetable request did not start');
      await pause(5);
    }
    // Metered bursts deliberately overlap work in the Worker.
    const overlaps = [[5, 0, 4, 2], [4, 5, 0, 2, 1], [4, 5, 1, 0, 3], [4, 0, 5, 3, 2], [4, 5, 3, 2, 0]];
    const burst = [];
    const burstSamples = [];
    for (const sequence of overlaps) {
      for (const index of sequence.slice(0, -1)) {
        click(index);
        await pause(24);
      }
      const last = sequence.at(-1);
      click(last);
      const start = trace.clicks.at(-1).at;
      burst.push(await settle(last, start));
      burstSamples.push({ finalCase: caseButton(last).querySelector('strong').textContent, ms: burst.at(-1) });
      if (!verifyTab()) throw new Error('A rapid case change altered the selected tab');
    }

    const isolated = [];
    for (const index of [1, 2, 3, 4, 5, 0, 1, 2, 3, 4, 5, 0]) {
      click(index);
      isolated.push(await settle(index, trace.clicks.at(-1).at));
    }
    await new Promise(resolve => setTimeout(resolve, 100));
    if (title.textContent !== 'South Station' || !verifyTab()) throw new Error('An older result replaced the final case');
    const cancels = trace.requests.filter(request => request.type === 'cancel');
    const outstandingCancels = cancels.filter(cancel => !trace.requests.some(request =>
      request.type === 'response' && request.id === cancel.id && request.at < cancel.at));
    const railCancels = outstandingCancels.filter(cancel => trace.requests.some(request =>
      request.type === 'plan' && request.rail && request.id === cancel.id));
    const longTasks = trace.longTasks.filter(item => item.at >= begin);
    return { isolated, burst, burstSamples, cancels: cancels.length, outstandingCancels: outstandingCancels.length,
      railCancels: railCancels.length, afterCancelResponses: outstandingCancels.filter(cancel => trace.requests.some(request =>
        request.type === 'response' && request.id === cancel.id && request.at > cancel.at)).length,
      longTasks: longTasks.length, longestMainThreadTaskMs: Math.max(0, ...longTasks.map(item => item.ms)) };
  }, titles);
  assert.deepEqual(errors, []);
  assert(report.outstandingCancels > 0 && report.railCancels > 0, 'The burst must include superseded in-flight rail work');
  const { isolated, burst, burstSamples, ...cancellation } = report;
  console.log(JSON.stringify({
    url, isolated: overview(isolated),
    lastClickInBurst: { ...overview(burst), samplesByCase: burstSamples.map(sample => ({ ...sample, ms: rounded(sample.ms) })) },
    ...cancellation
  }, null, 2));
} finally {
  await browser.close();
}
