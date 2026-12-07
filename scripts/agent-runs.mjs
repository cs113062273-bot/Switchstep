// Picks recorded agent runs for the app's Agent runs view and re-runs every
// graph decision in them against the native Relate store. The browser re-runs
// the same decisions with Relate WASM when the view opens.
//   node scripts/agent-runs.mjs [model suffix, default qwen3635ba3b] [arm, default toolsV5]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DECIDED, decide, recordedDecision } from '../src/agent-decisions.js';
import { getStation } from '../src/graph.js';
import { nativeGraph } from './native.mjs';

const [suffix = 'qwen3635ba3b', arm = 'toolsV5'] = process.argv.slice(2);
const root = new URL('../', import.meta.url);
const { query } = nativeGraph(fileURLToPath(new URL('store/mbta.rl', root)), true);
const parse = text => { try { return JSON.parse(text); } catch { return null; } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const sets = [['benchmark', `${arm}-gpu-${suffix}.json`], ['holdout', `${arm}-holdout-gpu-${suffix}.json`]]
  .filter(([, file]) => existsSync(new URL(`docs/agent-benchmark/${file}`, root)));
if (!sets.length) throw new Error(`No ${arm} runs for ${suffix}.`);
let decisions = 0, reproduced = 0;
const mismatches = [];
const all = [];
let meta;
for (const [set, file] of sets) {
  const run = JSON.parse(readFileSync(new URL(`docs/agent-benchmark/${file}`, root), 'utf8'));
  meta ||= { model: run.model, arm: run.arm, hardware: run.hardware, temperature: run.temperature, mcpServer: run.mcpServer };
  for (const row of run.rows) {
    const calls = row.calls.map(call => {
      const result = call.error ? null : parse(call.result);
      const decision = result && DECIDED.includes(call.tool) ? recordedDecision(call.tool, result) : null;
      const resolved = result && result.station && result.from ? { station: result.station, from: result.from, to: result.to, closed: result.closed || [] } : null;
      if (decision && resolved) {
        decisions++;
        const again = decide(query, call.tool, { ...resolved, pace: call.args.pace ?? 0.9 });
        if (same(again, decision)) reproduced++; else mismatches.push({ set, id: row.id, tool: call.tool, decision, again });
      }
      return { tool: call.tool, args: call.args, error: call.error ? String(call.result).replace(/^Error: /, '').slice(0, 400) : null,
        answer: result?.answer || result?.note || null, readAs: result?.inputReadAs || [], decision, resolved, pace: call.args.pace ?? 0.9 };
    });
    all.push({ set, id: row.id, type: row.type, station: row.station, from: row.from, to: row.to, question: row.text, truth: row.truth, correct: row.correct, parsed: row.parsed,
      seconds: row.seconds, calls, reply: row.reply, stationName: row.stationName });
  }
}

// One run per question type and set: correct, every decision reproduced, the
// fewest calls; plus one run where the tools read a made-up input, and one
// wrong answer, so the view shows how the model fails too.
const usable = item => item.calls.some(call => call.decision) && item.calls.length <= 6;
// The 3D view shows the trip the question asked about, with the closures of
// the model's call on it, or of its last call when it asked about another trip.
const scene = item => { const resolved = item.calls.filter(call => call.resolved).map(call => call.resolved);
  const last = resolved.at(-1);
  return resolved.find(row => row.from === item.from && row.to === item.to)
    || (last && last.station === item.station ? { ...last, from: item.from, to: item.to } : last); };
const picked = [];
const take = item => { if (item && !picked.includes(item)) picked.push(item); };
for (const set of ['benchmark', 'holdout']) {
  for (const type of [...new Set(all.filter(item => item.set === set).map(item => item.type))]) {
    take(all.filter(item => item.set === set && item.type === type && item.correct && usable(item))
      .sort((a, b) => a.calls.length - b.calls.length || a.id - b.id)[0]);
  }
}
take(all.filter(item => item.correct && usable(item) && item.calls.some(call => call.readAs.some(line => line.startsWith('station'))))
  .sort((a, b) => a.calls.length - b.calls.length)[0]);
take(all.filter(item => !item.correct && usable(item)).sort((a, b) => a.calls.length - b.calls.length || a.id - b.id)[0]);

const names = id => Object.fromEntries(getStation(query, id).points.map(point => [point.id, point.name]));
const runs = picked.map(item => ({ ...item, scene: scene(item), places: scene(item) ? names(scene(item).station) : {} }));
const out = { recorded: meta, decisions, reproduced, mismatches: mismatches.length, totals: Object.fromEntries(sets.map(([set]) => {
  const rows = all.filter(item => item.set === set);
  return [set, { questions: rows.length, correct: rows.filter(item => item.correct).length }];
})), runs };
writeFileSync(new URL('public/data/agent-runs.json', root), JSON.stringify(out) + '\n');
console.log(`${runs.length} runs picked; ${reproduced} of ${decisions} recorded graph decisions reproduced natively.`);
if (mismatches.length) console.log(JSON.stringify(mismatches.slice(0, 5), null, 1));
