// Does a small local model answer step-free questions better with Switchstep's
// Relate-backed MCP tools than on its own? Run: npm run eval:agent
// Needs Ollama (https://ollama.com) with the model pulled: ollama pull qwen2.5:7b
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { getStation } from '../src/graph.js';
import { analyze, stationImpact } from '../src/routing.js';
import { nativeGraph } from './native.mjs';

const MODEL = process.env.SWITCHSTEP_MODEL || 'qwen2.5:7b';
const OLLAMA = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434';
const MAX_STEPS = 10;
const snapshot = JSON.parse(readFileSync(new URL('../public/data/mbta.json', import.meta.url), 'utf8'));
const { query } = nativeGraph(fileURLToPath(new URL('../store/mbta.rl', import.meta.url)), true);

// ---------- Questions with engine-computed ground truth ----------
let seed = 20261207;
const random = () => ((seed = Math.imul(seed ^ (seed >>> 15), 2246822519) + 1442695041 >>> 0) / 2 ** 32);
const pick = items => items[Math.floor(random() * items.length)];
const shuffle = items => items.map(item => [random(), item]).sort((a, b) => a[0] - b[0]).map(([, item]) => item);

const stationLabel = name => /station$/i.test(name) ? name : `${name} station`;

function uniquePlaces(station) {
  const places = station.points.filter(point => point.accessible && ['Entrance', 'Platform'].includes(point.kind));
  const counts = new Map();
  for (const point of places) counts.set(point.name, (counts.get(point.name) || 0) + 1);
  return places.filter(point => counts.get(point.name) === 1);
}

const stations = shuffle(snapshot.stations.filter(station => station.lifts.length >= 2).map(station => station.id));
const questions = [];
const want = { reachNo: 6, reachYes: 6, critical: 9, restore: 9 };
const used = { reachNo: new Set(), reachYes: new Set(), critical: new Set(), restore: new Set() };
for (const id of stations) {
  const open = getStation(query, id);
  const places = uniquePlaces(open);
  const entrances = places.filter(point => point.kind === 'Entrance');
  const platforms = places.filter(point => point.kind === 'Platform');
  if (!entrances.length || !platforms.length) continue;
  const pairs = shuffle(entrances.flatMap(a => platforms.map(b => [a, b])));
  const fastest = (closed, a, b) => analyze(getStation(query, id, closed), a.id, b.id, 0).fastest?.seconds ?? null;

  // Reachability with one lift closed.
  for (const kind of ['reachNo', 'reachYes']) {
    if (used[kind].size >= want[kind] || used.reachNo.has(id) || used.reachYes.has(id)) continue;
    let made = false;
    for (const lift of shuffle(open.lifts)) {
      for (const [a, b] of pairs) {
        if (fastest([], a, b) === null) continue;
        const after = fastest([lift.id], a, b);
        if ((kind === 'reachNo') !== (after === null)) continue;
        const usesLift = analyze(open, a.id, b.id, 0).fastest.edges.some(edge => edge.facility === lift.id);
        if (kind === 'reachYes' && !usesLift) continue;
        questions.push({ type: 'reach', station: id, closed: [lift.id],
          text: `At ${stationLabel(open.name)}, elevator #${lift.id} is out of service. Can a wheelchair user travel step-free from "${a.name}" to "${b.name}"? If yes, how many seconds does the mapped step-free route take?`,
          truth: { reachable: after !== null, seconds: after } });
        used[kind].add(id);
        made = true;
        break;
      }
      if (made) break;
    }
  }

  // Most critical lift.
  if (used.critical.size < want.critical && !used.critical.has(id)) {
    const ranked = stationImpact(open).lifts.map(lift => [lift.id, lift.impact.count]).sort((a, b) => b[1] - a[1]);
    if (ranked[0][1] > 0 && ranked[0][1] > (ranked[1]?.[1] ?? -1)) {
      questions.push({ type: 'critical', station: id,
        text: `At ${stationLabel(open.name)}, which single elevator's closure would cut the most step-free connections between entrances and platforms? Give the elevator number.`,
        truth: { lift: ranked[0][0] } });
      used.critical.add(id);
    }
  }

  // Which one of two closed lifts to repair first.
  if (used.restore.size < want.restore && !used.restore.has(id) && open.lifts.length >= 3) {
    outer: for (const x of shuffle(open.lifts)) {
      for (const y of open.lifts) {
        if (x.id >= y.id) continue;
        for (const [a, b] of pairs.slice(0, 40)) {
          if (fastest([], a, b) === null || fastest([x.id, y.id], a, b) !== null) continue;
          const byX = fastest([y.id], a, b) !== null;
          const byY = fastest([x.id], a, b) !== null;
          if (byX === byY) continue;
          questions.push({ type: 'restore', station: id, closed: [x.id, y.id],
            text: `At ${stationLabel(open.name)}, elevators #${x.id} and #${y.id} are both out of service, so a wheelchair user cannot get from "${a.name}" to "${b.name}". Repairing which ONE of these two elevators restores that step-free trip? Give the elevator number.`,
            truth: { lift: byX ? x.id : y.id } });
          used.restore.add(id);
          break outer;
        }
      }
    }
  }
  if (Object.keys(want).every(kind => used[kind].size >= want[kind])) break;
}

if (process.argv.includes('--questions')) {
  for (const question of questions) console.log(question.type, JSON.stringify(question.truth), '|', question.text);
  console.log(questions.length, 'questions');
  process.exit(0);
}

// ---------- Scoring ----------
function score(question, reply) {
  const line = (reply.match(/ANSWER:\s*(.+)/gi) || []).pop()?.replace(/ANSWER:\s*/i, '').trim() || '';
  if (question.type === 'reach') {
    const yes = /^yes\b/i.test(line), no = /^no\b/i.test(line);
    if (!yes && !no) return { correct: false, parsed: line, yesNo: false };
    if (no) return { correct: !question.truth.reachable, yesNo: !question.truth.reachable, parsed: line };
    const seconds = Number(line.match(/(\d+(?:\.\d+)?)/)?.[1]);
    const truth = question.truth.seconds;
    const timeOk = truth !== null && Number.isFinite(seconds) && Math.abs(seconds - truth) <= Math.max(30, truth * 0.15);
    return { correct: question.truth.reachable && timeOk, yesNo: question.truth.reachable, parsed: line };
  }
  const number = line.match(/#?\s*(\d+)/)?.[1];
  return { correct: number === question.truth.lift, parsed: line };
}

// ---------- Agent ----------
const SYSTEM = `You answer step-free (wheelchair) access questions about Boston MBTA stations.
Be precise. End your reply with exactly one final line in this format:
- For "can a wheelchair user travel" questions: "ANSWER: YES <seconds>" or "ANSWER: NO".
- For elevator questions: "ANSWER: <elevator number>".`;
const TOOL_HINT = `
You have tools backed by a graph of the station's GTFS pathways and lifts. Use them instead of guessing:
find_waypoint resolves station and place names to IDs; inspect_station lists places and lifts;
plan_step_free_transfer routes between two place IDs with optional closed lift IDs (fastest is null when no route exists, and restoration lists lifts whose reopening restores it);
rank_critical_lifts ranks lifts by the connections their closure cuts.`;

// Per-leg geometry is omitted from tool results to fit a small model's context.
const OMIT = new Set(['legs', 'attempts', 'legIds', 'examples', 'endpoints', 'connectivity', 'dependencies', 'source', 'alternateEntrances']);
const compact = value => JSON.stringify(value, (key, item) => OMIT.has(key) ? undefined : item);

async function chat(messages, tools) {
  const response = await fetch(`${OLLAMA}/api/chat`, {
    method: 'POST',
    body: JSON.stringify({ model: MODEL, messages, tools, stream: false, options: { temperature: 0, num_ctx: 16384, seed: 7 } })
  });
  if (!response.ok) throw new Error(`Ollama ${response.status}: ${await response.text()}`);
  return (await response.json()).message;
}

async function ask(question, client, tools) {
  const messages = [{ role: 'system', content: SYSTEM + (client ? TOOL_HINT : '') }, { role: 'user', content: question.text }];
  const trace = [];
  const started = performance.now();
  for (let step = 0; step <= MAX_STEPS; step++) {
    const message = await chat(messages, client ? tools : undefined);
    messages.push(message);
    if (!message.tool_calls?.length || step === MAX_STEPS) {
      return { reply: message.content || '', trace, seconds: (performance.now() - started) / 1000 };
    }
    for (const call of message.tool_calls) {
      const { name, arguments: args } = call.function;
      let content;
      try {
        const result = await client.callTool({ name, arguments: args });
        content = result.isError ? `Error: ${result.content?.[0]?.text}` : compact(result.structuredContent);
        trace.push({ tool: name, args, error: !!result.isError });
      } catch (error) {
        content = `Error: ${error.message}`;
        trace.push({ tool: name, args, error: true });
      }
      messages.push({ role: 'tool', tool_name: name, content: content.slice(0, 24000) });
    }
  }
}

const client = new Client({ name: 'switchstep-agent-eval', version: '1.0.0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('./mcp.mjs', import.meta.url))] }));
const allowed = ['find_waypoint', 'inspect_station', 'plan_step_free_transfer', 'rank_critical_lifts'];
const tools = (await client.listTools()).tools.filter(tool => allowed.includes(tool.name)).map(tool => ({
  type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.inputSchema }
}));

const rows = [];
for (const [index, question] of questions.entries()) {
  const row = { ...question };
  for (const condition of ['modelOnly', 'withGraphTools']) {
    const run = await ask(question, condition === 'withGraphTools' ? client : null, tools);
    row[condition] = { ...score(question, run.reply), seconds: Number(run.seconds.toFixed(1)), toolCalls: run.trace.length,
      toolErrors: run.trace.filter(item => item.error).length, tools: run.trace.map(item => item.tool), reply: run.reply.slice(-400) };
  }
  rows.push(row);
  console.log(`${index + 1}/${questions.length} ${question.type} ${question.station}: model ${row.modelOnly.correct ? '✓' : '✗'} · tools ${row.withGraphTools.correct ? '✓' : '✗'} (${row.withGraphTools.toolCalls} calls)`);
}
await client.close();

const summarize = filter => {
  const sample = rows.filter(filter);
  const stat = condition => ({
    correct: sample.filter(row => row[condition].correct).length,
    medianSeconds: [...sample.map(row => row[condition].seconds)].sort((a, b) => a - b)[Math.floor(sample.length / 2)],
    toolCalls: sample.reduce((sum, row) => sum + row[condition].toolCalls, 0),
    toolErrors: sample.reduce((sum, row) => sum + row[condition].toolErrors, 0)
  });
  return { questions: sample.length, modelOnly: stat('modelOnly'), withGraphTools: stat('withGraphTools') };
};
const report = {
  model: MODEL, temperature: 0, maxToolSteps: MAX_STEPS, seed: 20261207,
  totals: { all: summarize(() => true), reach: summarize(row => row.type === 'reach'),
    critical: summarize(row => row.type === 'critical'), restore: summarize(row => row.type === 'restore') },
  environment: { node: process.version, platform: `${os.platform()} ${os.arch()}`, data: snapshot.source.version },
  rows
};
writeFileSync(new URL('../docs/agent-eval.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report.totals, null, 2));
