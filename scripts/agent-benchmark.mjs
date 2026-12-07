// Second agent benchmark: 100 new questions, five question types, rider-style
// wording, and four information conditions for the same local model:
//   modelOnly  - no station information
//   rawData    - the station's raw places, elevators and directed pathways in the prompt
//   toolsV1    - the original MCP tools (commit 334ee0d)
//   toolsV2    - the MCP tools of the first benchmark run (commit e830ddd)
//   toolsSchema - ablation: the same four tools as toolsV2 with only the
//                current output schema (reachability stated by the graph, no
//                repair or other-situation times in plan_step_free_transfer)
//   toolsRepair - toolsSchema plus plan_after_repair
//   toolsV3    - toolsRepair plus choose_lift_repair and list_essential_lifts
//   toolsV4    - (commit 04d3a24) the toolsV3 tools with input reading: a made-up station ID
//                or a loose place name is read when only one station or place
//                fits, and each reading is reported (inputReadAs)
//   toolsV5    - (commit ba1505a) toolsV4 where a guessed station must hold the trip's
//                places and closed lifts, and an @exit answer names the exit it chose
// toolsSchema, toolsRepair and toolsV3 run the server of commit 85348c0, the
// one their published results used.
// --holdout builds a second set (seed 20261207) with new wording and new
// structures: leaving a station (platform to exit), three closures, trips no
// repair can restore, and which closed elevators each restore a trip (a list,
// possibly none). None of its wording or structures was used while the
// tools were changed. --tools-check calls the
// current tools directly for every question and scores their answer field
// against the oracle, with no model involved.
// Ground truth comes from scripts/oracle.mjs, which reads the raw JSON and
// shares no code with Relate or src/routing.js.
//
// Run one condition at a time; each writes its own checkpointed file:
//   node scripts/agent-benchmark.mjs --arm=modelOnly
//   node scripts/agent-benchmark.mjs --questions      (print questions and answers)
//   node scripts/agent-benchmark.mjs --summary        (merge finished arms into docs/agent-benchmark.json)
// SWITCHSTEP_GPU=1 lets Ollama use the GPU; the default is CPU-only.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { connectedPairs, distances, places, rawEdges } from './oracle.mjs';

const MODEL = process.env.SWITCHSTEP_MODEL || 'qwen2.5:7b';
const OLLAMA = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434';
const GPU = process.env.SWITCHSTEP_GPU === '1';
const MAX_STEPS = 10;
const MAX_TOKENS = 768;
const THINKS = /^qwen3/i.test(MODEL);
const NUM_GPU = Number(process.env.SWITCHSTEP_NUM_GPU) || 99;
const MAX_EDGES = 260;
const ORIGINAL_SEED = 20261210;
// --fresh=SEED draws a new set with the holdout's structures and wording from
// another seed, for a change designed after both published sets were seen.
const FRESH = Number(process.argv.find(arg => arg.startsWith('--fresh='))?.slice(8)) || 0;
const HOLDOUT = process.argv.includes('--holdout') || !!FRESH;
const SEED = FRESH || (HOLDOUT ? 20261207 : ORIGINAL_SEED);
// GPU runs are kept apart from the CPU runs so no comparison mixes hardware.
const suffix = (FRESH ? `-fresh${FRESH}` : HOLDOUT ? '-holdout' : '') + (process.env.SWITCHSTEP_GPU === '1' ? '-gpu' : '')
// Other models get their own files, so the qwen2.5:7b runs are never resumed or overwritten.
  + (MODEL === 'qwen2.5:7b' ? '' : '-' + MODEL.replace(/[^a-z0-9]+/gi, ''));
const ARMS = ['modelOnly', 'rawData', 'toolsV1', 'toolsV2', 'toolsSchema', 'toolsRepair', 'toolsV3', 'toolsV4', 'toolsV5'];
const root = new URL('../', import.meta.url);
const snapshot = JSON.parse(readFileSync(new URL('public/data/mbta.json', root), 'utf8'));
const runs = new URL('docs/agent-benchmark/', root);
mkdirSync(runs, { recursive: true });

let seed = SEED;
const random = () => ((seed = Math.imul(seed ^ (seed >>> 15), 2246822519) + 1442695041 >>> 0) / 2 ** 32);
const pick = items => items[Math.floor(random() * items.length)];
const shuffle = items => items.map(item => [random(), item]).sort((a, b) => a[0] - b[0]).map(([, item]) => item);

// ---------- Wording ----------
// None of these templates was used while the MCP tools were being changed.
const stationNames = name => [name, `${name} station`, name.toLowerCase(), `the ${name} stop`];
const wording = {
  reach1: [
    (s, a, b, l) => `I use a wheelchair and I'm heading into ${s} through "${a}". Elevator ${l[0]} is broken today. Can I still get to the "${b}" platform without stairs, and roughly how long will it take?`,
    (s, a, b, l) => `${s}: lift #${l[0]} is down. Is there still a step-free way from the ${a} entrance to the ${b} platform? Give the time in seconds if so.`,
    (s, a, b, l) => `My mother uses a mobility scooter. At ${s}, with elevator ${l[0]} out of order, could she go from "${a}" to the "${b}" trains step-free? How many seconds?`
  ],
  reach2: [
    (s, a, b, l) => `Two elevators at ${s} are out of service right now: ${l[0]} and ${l[1]}. Can a wheelchair user still reach the "${b}" platform from "${a}"? If yes, how long in seconds?`,
    (s, a, b, l) => `Elevators #${l[0]} and #${l[1]} are both closed at ${s}. Step-free from ${a} to the ${b} platform: possible or not, and how many seconds?`
  ],
  critical: [
    s => `If the MBTA could keep only one elevator at ${s} running perfectly, which one matters most, meaning its outage would break the most step-free entrance/platform connections?`,
    s => `At ${s}, which elevator is the single biggest point of failure for step-free access between entrances and platforms?`
  ],
  repair: [
    (s, a, b, l) => `At ${s}, elevators ${l[0]} and ${l[1]} are out and I can't get from "${a}" to the "${b}" platform. The crew can fix only one of them first. Which one gets me through?`,
    (s, a, b, l) => `${s} has elevators #${l[0]} and #${l[1]} closed, blocking the step-free trip from ${a} to the ${b} platform. Reopening which single elevator restores the trip?`
  ],
  essential: [
    (s, a, b) => `For a step-free trip at ${s} from "${a}" to the "${b}" platform, which elevators can't be missed, meaning that if any one of them alone closes, the trip becomes impossible? List the numbers, or say none.`,
    (s, a, b) => `Which elevators at ${s} are single points of failure for going step-free from the ${a} entrance to the ${b} platform? Give every such elevator number, or none.`
  ]
};

// ---------- Questions with oracle ground truth ----------
function uniquePlaces(raw) {
  const all = places(raw);
  const counts = new Map();
  for (const point of all) counts.set(point.name, (counts.get(point.name) || 0) + 1);
  return all.filter(point => counts.get(point.name) === 1);
}

function buildQuestions() {
  const want = { reach1Yes: 16, reach1No: 16, reach2Yes: 8, reach2No: 8, critical: 16, repair: 20, essentialSome: 14, essentialNone: 6 };
  const made = Object.fromEntries(Object.keys(want).map(key => [key, 0]));
  const perStation = new Map();
  const questions = [];
  const eligible = shuffle(snapshot.stations.filter(raw => raw.lifts.length >= 2 && raw.edges.length <= MAX_EDGES));
  // Several passes so each station contributes a few questions of different kinds.
  for (let pass = 0; pass < 6 && Object.keys(want).some(key => made[key] < want[key]); pass++) {
    for (const raw of eligible) {
      if ((perStation.get(raw.id) || 0) >= 4) continue;
      const placesHere = uniquePlaces(raw);
      const entrances = placesHere.filter(point => point.kind === 'Entrance');
      const platforms = placesHere.filter(point => point.kind === 'Platform');
      if (!entrances.length || !platforms.length) continue;
      const lifts = raw.lifts.map(lift => lift.id);
      const pairs = shuffle(entrances.flatMap(a => platforms.map(b => [a, b])));
      const time = (closed, a, b) => distances(rawEdges(raw, closed), a.id).get(b.id) ?? null;
      const name = pick(stationNames(raw.name));
      const add = (key, type, text, truth, extra = {}) => {
        questions.push({ id: questions.length + 1, type, station: raw.id, stationName: raw.name, text, truth, ...extra });
        made[key]++;
        perStation.set(raw.id, (perStation.get(raw.id) || 0) + 1);
      };
      const kinds = shuffle(['reach1', 'reach2', 'critical', 'repair', 'essential']);
      let added = false;
      for (const kind of kinds) {
        if (added) break;
        if (questions.some(q => q.station === raw.id && q.type === kind)) continue;
        if (kind === 'reach1') {
          const yes = made.reach1Yes < want.reach1Yes, no = made.reach1No < want.reach1No;
          if (!yes && !no) continue;
          outer: for (const lift of shuffle(lifts)) {
            for (const [a, b] of pairs) {
              const before = time([], a, b);
              if (before === null) continue;
              const after = time([lift], a, b);
              // Reachable cases must be slowed by the closure, so the answer is not the normal time.
              const key = after === null ? 'reach1No' : after > before ? 'reach1Yes' : null;
              if (!key || made[key] >= want[key]) continue;
              add(key, 'reach', pick(wording.reach1)(name, a.name, b.name, [lift]), { reachable: after !== null, seconds: after }, { closed: [lift], from: a.id, to: b.id });
              added = true;
              break outer;
            }
          }
        } else if (kind === 'reach2' && lifts.length >= 3) {
          if (made.reach2Yes >= want.reach2Yes && made.reach2No >= want.reach2No) continue;
          outer: for (const x of shuffle(lifts)) {
            for (const y of shuffle(lifts)) {
              if (x >= y) continue;
              for (const [a, b] of pairs.slice(0, 30)) {
                const before = time([], a, b);
                if (before === null) continue;
                const after = time([x, y], a, b);
                const key = after === null ? 'reach2No' : after > before ? 'reach2Yes' : null;
                if (!key || made[key] >= want[key]) continue;
                add(key, 'reach', pick(wording.reach2)(name, a.name, b.name, [x, y]), { reachable: after !== null, seconds: after }, { closed: [x, y], from: a.id, to: b.id });
                added = true;
                break outer;
              }
            }
          }
        } else if (kind === 'critical' && made.critical < want.critical) {
          const choices = places(raw);
          const base = connectedPairs(rawEdges(raw), choices).size;
          const ranked = lifts.map(id => [id, base - connectedPairs(rawEdges(raw, [id]), choices).size]).sort((a, b) => b[1] - a[1]);
          if (ranked[0][1] > 0 && ranked[0][1] > ranked[1][1]) {
            add('critical', 'critical', pick(wording.critical)(name), { lift: ranked[0][0] });
            added = true;
          }
        } else if (kind === 'repair' && lifts.length >= 3 && made.repair < want.repair) {
          outer: for (const x of shuffle(lifts)) {
            for (const y of lifts) {
              if (x >= y) continue;
              for (const [a, b] of pairs.slice(0, 40)) {
                if (time([], a, b) === null || time([x, y], a, b) !== null) continue;
                const byX = time([y], a, b) !== null, byY = time([x], a, b) !== null;
                if (byX === byY) continue;
                const order = random() < .5 ? [x, y] : [y, x];
                add('repair', 'repair', pick(wording.repair)(name, a.name, b.name, order), { lift: byX ? x : y }, { closed: [x, y], from: a.id, to: b.id });
                added = true;
                break outer;
              }
            }
          }
        } else if (kind === 'essential') {
          for (const [a, b] of pairs) {
            if (time([], a, b) === null) continue;
            const essential = lifts.filter(id => time([id], a, b) === null).sort();
            const key = essential.length ? 'essentialSome' : 'essentialNone';
            if (made[key] >= want[key]) continue;
            add(key, 'essential', pick(wording.essential)(name, a.name, b.name), { lifts: essential }, { from: a.id, to: b.id });
            added = true;
            break;
          }
        }
      }
    }
  }
  return { questions, made, want };
}

// ---------- Holdout: new wording, new structures ----------
const holdoutNames = name => [`${name} (MBTA)`, `the ${name} T stop`, `${name} on the T`];
const list = ids => ids.map(id => `#${id}`).join(', ');
const holdoutWording = {
  exit: [
    (s, a, b, l) => `Getting off at ${s} on the "${a}" platform with my wheelchair. Elevator ${list(l)} is out of service. Can I reach the street at "${b}" without steps? Seconds if yes.`,
    (s, a, b, l) => `Arriving at ${s} (${a} side). With ${list(l)} not working, is there an accessible way out through ${b}? How long, in seconds?`
  ],
  three: [
    (s, a, b, l) => `Three lifts are dead at ${s} today (${list(l)}). Starting at the "${a}" entrance, can I roll all the way to the "${b}" trains? Time in seconds?`,
    (s, a, b, l) => `${s} maintenance closes elevators ${list(l)} at once. Wheelchair trip ${a} to platform ${b}: still doable? If so, seconds.`
  ],
  never: [
    (s, a, b, l) => `Quick check for ${s}: ${list(l)} is closed. Is "${a}" to the "${b}" platform doable without stairs, and in how many seconds?`
  ],
  repairSet: [
    (s, a, b, l) => `At ${s}, elevators ${list(l)} are all closed and the step-free route from "${a}" to the "${b}" platform is cut. Which of those elevators would, reopened on its own, make the trip step-free again? Give every one that works, or none.`,
    (s, a, b, l) => `${s} dispatcher here: ${list(l)} down, rider stuck between ${a} and the ${b} platform. List each closed elevator whose repair alone gets them through, or say none.`
  ],
  exitEssential: [
    (s, a, b) => `Leaving ${s} from the "${a}" platform to the "${b}" exit step-free: which elevators would block me if just that one failed? List all, or none.`,
    (s, a, b) => `For the accessible exit route at ${s} from platform ${a} out to ${b}, name every elevator that is a single point of failure, or none.`
  ]
};

const GROUP = { exitYes: 'leave station', exitNo: 'leave station', threeYes: 'three closures', threeNo: 'three closures', never: 'no repair helps',
  repairSome: 'which closed lifts restore', repairNone: 'which closed lifts restore', exitSome: 'essential lifts, leaving', exitNone: 'essential lifts, leaving' };
function buildHoldout() {
  const want = { exitYes: 12, exitNo: 12, threeYes: 6, threeNo: 6, never: 6, repairSome: 10, repairNone: 6, exitSome: 8, exitNone: 4 };
  const made = Object.fromEntries(Object.keys(want).map(key => [key, 0]));
  const questions = [];
  const eligible = shuffle(snapshot.stations.filter(raw => raw.lifts.length >= 2 && raw.edges.length <= MAX_EDGES));
  for (let pass = 0; pass < 6 && Object.keys(want).some(key => made[key] < want[key]); pass++) {
    for (const raw of eligible) {
      if (questions.filter(q => q.station === raw.id).length >= 3) continue;
      const placesHere = uniquePlaces(raw);
      const entrances = placesHere.filter(point => point.kind === 'Entrance');
      const platforms = placesHere.filter(point => point.kind === 'Platform');
      if (!entrances.length || !platforms.length) continue;
      const lifts = shuffle(raw.lifts.map(lift => lift.id));
      const inbound = shuffle(entrances.flatMap(a => platforms.map(b => [a, b]))).slice(0, 30);
      const outbound = shuffle(platforms.flatMap(a => entrances.map(b => [a, b]))).slice(0, 30);
      const time = (closed, a, b) => distances(rawEdges(raw, closed), a.id).get(b.id) ?? null;
      const name = pick(holdoutNames(raw.name));
      const add = (key, type, text, truth, extra) => {
        // structure (kept as generated, so the set does not change) only stops a
        // station from repeating a kind; group is the reporting label.
        questions.push({ id: questions.length + 1, type, structure: key.replace(/Yes|No|Some|None$/, ''), group: GROUP[key], station: raw.id, stationName: raw.name, text, truth, ...extra });
        made[key]++;
      };
      const room = key => made[key] < want[key];
      const kind = pick(['exit', 'three', 'never', 'repairSet', 'exitEssential'].filter(k => !questions.some(q => q.station === raw.id && q.structure === k)));
      if (kind === 'exit') {
        outer: for (const lift of lifts) for (const [a, b] of outbound) {
          const before = time([], a, b), after = time([lift], a, b);
          const key = before === null ? null : after === null ? 'exitNo' : after > before ? 'exitYes' : null;
          if (!key || !room(key)) continue;
          add(key, 'reach', pick(holdoutWording.exit)(name, a.name, b.name, [lift]), { reachable: after !== null, seconds: after }, { closed: [lift], from: a.id, to: b.id });
          break outer;
        }
      } else if (kind === 'three' && lifts.length >= 4) {
        const closed = lifts.slice(0, 3).sort();
        for (const [a, b] of inbound) {
          const before = time([], a, b), after = time(closed, a, b);
          const key = before === null ? null : after === null ? 'threeNo' : after > before ? 'threeYes' : null;
          if (!key || !room(key)) continue;
          add(key, 'reach', pick(holdoutWording.three)(name, a.name, b.name, closed), { reachable: after !== null, seconds: after }, { closed, from: a.id, to: b.id });
          break;
        }
      } else if (kind === 'never' && room('never')) {
        const pair = inbound.find(([a, b]) => time([], a, b) === null);
        if (pair) add('never', 'reach', pick(holdoutWording.never)(name, pair[0].name, pair[1].name, [lifts[0]]), { reachable: false, seconds: null }, { closed: [lifts[0]], from: pair[0].id, to: pair[1].id });
      } else if (kind === 'repairSet' && lifts.length >= 3) {
        outer: for (const size of [2, 3]) for (const [a, b] of inbound) {
          const closed = lifts.slice(0, size).sort();
          if (time(closed, a, b) !== null) continue;
          const restoring = closed.filter(id => time(closed.filter(other => other !== id), a, b) !== null).sort();
          const key = restoring.length ? 'repairSome' : 'repairNone';
          if (!room(key)) continue;
          add(key, 'repairSet', pick(holdoutWording.repairSet)(name, a.name, b.name, closed), { lifts: restoring }, { closed, from: a.id, to: b.id });
          break outer;
        }
      } else if (kind === 'exitEssential') {
        for (const [a, b] of outbound) {
          if (time([], a, b) === null) continue;
          const essential = raw.lifts.map(lift => lift.id).filter(id => time([id], a, b) === null).sort();
          const key = essential.length ? 'exitSome' : 'exitNone';
          if (!room(key)) continue;
          add(key, 'essential', pick(holdoutWording.exitEssential)(name, a.name, b.name), { lifts: essential }, { from: a.id, to: b.id });
          break;
        }
      }
    }
  }
  return { questions, made, want };
}

const { questions, made, want } = HOLDOUT ? buildHoldout() : buildQuestions();

if (process.argv.includes('--questions')) {
  for (const q of questions) console.log(q.id, q.type, q.station, JSON.stringify(q.truth), '|', q.text);
  console.log(questions.length, 'questions at', new Set(questions.map(q => q.station)).size, 'stations', made, want);
  process.exit(0);
}

// ---------- Scoring ----------
const liftIds = new Map(snapshot.stations.map(raw => [raw.id, new Set(raw.lifts.map(lift => lift.id))]));
function score(question, reply) {
  const line = (reply.match(/ANSWER:\s*(.+)/gi) || []).pop()?.replace(/ANSWER:\s*/i, '').trim() || '';
  const known = liftIds.get(question.station);
  const numbers = [...line.matchAll(/#?\s*(\d{2,})/g)].map(match => match[1]);
  if (question.type === 'reach') {
    const yes = /^yes\b/i.test(line), no = /^no\b/i.test(line);
    const truth = question.truth;
    if (!yes && !no) return { correct: false, answered: false, parsed: line };
    if (no) return { correct: !truth.reachable, reachabilityCorrect: !truth.reachable, answered: true, parsed: line };
    const seconds = Number(line.match(/(\d+(?:\.\d+)?)/)?.[1]);
    const error = truth.reachable && Number.isFinite(seconds) ? Math.abs(seconds - truth.seconds) : null;
    return { correct: truth.reachable && error !== null && error <= Math.max(30, truth.seconds * .15), reachabilityCorrect: truth.reachable,
      answered: true, timeError: error, parsed: line,
      // Claiming a route for a trip with no step-free path is unsupported by the data.
      unsupported: !truth.reachable };
  }
  const fabricated = numbers.filter(id => !known.has(id));
  if (question.type === 'essential' || question.type === 'repairSet') {
    const none = /^none\b/i.test(line) || /\bnone\b/i.test(line) && !numbers.length;
    const given = [...new Set(numbers)].sort();
    const answered = none || given.length > 0;
    const correct = answered && (none ? question.truth.lifts.length === 0 : given.join() === question.truth.lifts.join());
    return { correct, answered, parsed: line, unsupported: fabricated.length > 0 };
  }
  const number = numbers[0];
  return { correct: number === question.truth.lift, answered: !!number, parsed: line, unsupported: fabricated.length > 0 };
}

// ---------- Prompts ----------
const SYSTEM = `You answer step-free (wheelchair) access questions about Boston MBTA stations.
Platform names usually name the direction of travel (for example "Copley & West" or "Ashmont/Braintree"), not another station.
Keep your reasoning short. End your reply with exactly one final line in this format:
- For "can I get there" questions: "ANSWER: YES <seconds>" or "ANSWER: NO".
- For a question asking for one elevator: "ANSWER: <elevator number>".
- For a question asking for a list of elevators: "ANSWER: <number>, <number>" or "ANSWER: NONE".`;
const TOOL_HINT = `
You have tools backed by a graph of the station's GTFS pathways and lifts. Use them instead of guessing.`;
const RAW_HINT = `
The station's complete pathway data is included with the question. Every directed pathway is listed with its time in seconds and the elevator it needs, if any. A trip is step-free only along these pathways, and a pathway is unusable while its elevator is closed.`;

function rawContext(raw) {
  const edges = rawEdges(raw);
  return `\n\nStation data for ${raw.name} (GTFS pathways, seconds at 0.9 m/s):
Places (id | name | kind):
${raw.points.map(point => `${point.id} | ${point.name} | ${point.kind}${point.accessible ? '' : ' (not step-free)'}`).join('\n')}
Elevators (number | name):
${raw.lifts.map(lift => `${lift.id} | ${lift.name}`).join('\n')}
Directed pathways (from -> to | seconds | elevator):
${edges.map(edge => `${edge.from} -> ${edge.to} | ${edge.seconds}${edge.facility ? ` | ${edge.facility}` : ''}`).join('\n')}`;
}

const OMIT = new Set(['legs', 'attempts', 'legIds', 'examples', 'endpoints', 'connectivity', 'dependencies', 'source', 'alternateEntrances']);
const compact = value => JSON.stringify(value, (key, item) => OMIT.has(key) ? undefined : item);

let retries = 0;
async function chat(messages, tools) {
  let lastError = '';
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(`${OLLAMA}/api/chat`, {
        method: 'POST',
        // Qwen3 models answer without their thinking mode, so every model gets
        // the same reply budget. SWITCHSTEP_NUM_GPU offloads only some layers
        // when a model is larger than GPU memory.
        body: JSON.stringify({ model: MODEL, messages, tools, stream: false, ...(THINKS ? { think: false } : {}),
          options: { temperature: 0, num_ctx: 16384, seed: 7, num_predict: MAX_TOKENS, num_gpu: GPU ? NUM_GPU : 0 } }),
        signal: AbortSignal.timeout(1_800_000)
      });
      if (response.ok) return (await response.json()).message;
      const text = await response.text();
      // A repetition abort is deterministic at temperature 0: retrying repeats
      // it, so it is recorded at once as a failed answer.
      if (response.status < 500 || attempt >= 8 || /repeat limit/.test(text)) throw new Error(`Ollama ${response.status}: ${text}`);
      lastError = `${response.status} ${text.slice(0, 200)}`;
    } catch (error) {
      if (error.name === 'TimeoutError' || attempt >= 8 || /^Ollama 4|repeat limit/.test(error.message)) throw error;
      lastError = error.message.slice(0, 200);
    }
    retries++;
    console.error(`retrying Ollama request (attempt ${attempt + 2}): ${lastError}`);
    await new Promise(resolve => setTimeout(resolve, 10000 * (attempt + 1)));
  }
}

async function ask(question, arm, client, tools) {
  const raw = snapshot.stations.find(station => station.id === question.station);
  const system = SYSTEM + (arm === 'rawData' ? RAW_HINT : client ? TOOL_HINT : '');
  const user = question.text + (arm === 'rawData' ? rawContext(raw) : '');
  const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
  const trace = [];
  const started = performance.now();
  for (let step = 0; step <= MAX_STEPS; step++) {
    let message;
    try {
      message = await chat(messages, client ? tools : undefined);
    } catch (error) {
      return { reply: `(no reply: ${error.name} ${String(error.message).slice(0, 300)})`, trace, seconds: (performance.now() - started) / 1000, failed: error.name };
    }
    messages.push(message);
    if (!message.tool_calls?.length || step === MAX_STEPS) return { reply: message.content || '', trace, seconds: (performance.now() - started) / 1000 };
    for (const call of message.tool_calls) {
      const { name, arguments: args } = call.function;
      let content;
      try {
        const result = await client.callTool({ name, arguments: args });
        content = result.isError ? `Error: ${result.content?.[0]?.text}` : compact(result.structuredContent);
        // The exact text the model received, so a reader can see what it read.
        trace.push({ tool: name, args, error: !!result.isError, result: content.slice(0, 24000) });
      } catch (error) {
        content = `Error: ${error.message}`;
        trace.push({ tool: name, args, error: true, result: content });
      }
      messages.push({ role: 'tool', tool_name: name, content: content.slice(0, 24000) });
    }
  }
}

// ---------- Summary ----------
const median = values => {
  const sorted = values.filter(value => value != null).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const p95 = values => {
  const sorted = values.filter(value => value != null).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(.95 * sorted.length) - 1)] : null;
};
// The final ANSWER line can be right while the reply's body says otherwise.
// For reachability questions a reply is strictly correct only if no sentence
// before the answer claims a route for a blocked trip, or denies one for a
// reachable trip. Conditional sentences (if, once, after, unless) are
// hypotheticals and are not counted. A keyword check, listed per question
// in bodyContradictions so each flag can be read.
const POSITIVE = /\b(yes|is possible|you can|can still|can get|can reach|there is (still )?an? (step-free |accessible )?(route|way|path))\b/i;
const NEGATIVE = /\b(no step-free|not possible|impossible|cannot|can't|unreachable|no (accessible |step-free )?(route|way|path))\b/i;
const NEGATION = /\b(no|not|cannot|can't|isn't|unable|impossible|without)\b/i;
const CONDITIONAL = /\b(if|once|after|unless|would)\b/i;
function bodyContradiction(row) {
  if (row.type !== 'reach' || !row.correct) return false;
  const body = row.reply.replace(/ANSWER:.*$/gim, '');
  return body.split(/(?<=[.!?])\s+|\n+/).some(sentence => !CONDITIONAL.test(sentence) && (row.truth.reachable
    ? NEGATIVE.test(sentence)
    : POSITIVE.test(sentence) && !NEGATION.test(sentence)));
}

function summarize(rows) {
  const of = filter => rows.filter(filter);
  const rate = sample => ({ correct: sample.filter(row => row.correct).length, questions: sample.length });
  const reach = of(row => row.type === 'reach');
  const contradicted = rows.filter(bodyContradiction);
  return {
    all: rate(rows),
    strict: { correct: rows.filter(row => row.correct && !bodyContradiction(row)).length, questions: rows.length,
      bodyContradictions: contradicted.map(row => row.id) },
    reachability: { ...rate(reach), reachabilityCorrect: reach.filter(row => row.reachabilityCorrect).length,
      reachable: rate(of(row => row.type === 'reach' && row.truth.reachable)), unreachable: rate(of(row => row.type === 'reach' && !row.truth.reachable)),
      oneLiftClosed: rate(of(row => row.type === 'reach' && row.closed.length === 1)), twoLiftsClosed: rate(of(row => row.type === 'reach' && row.closed.length === 2)) },
    travelTime: { answeredReachable: reach.filter(row => row.timeError != null).length,
      medianErrorSeconds: median(reach.map(row => row.timeError)), p95ErrorSeconds: p95(reach.map(row => row.timeError)),
      exact: reach.filter(row => row.timeError === 0).length },
    criticalLift: rate(of(row => row.type === 'critical')),
    repairChoice: rate(of(row => row.type === 'repair')),
    repairSet: rate(of(row => row.type === 'repairSet')),
    byGroup: Object.fromEntries([...new Set(questions.map(q => q.group).filter(Boolean))]
      .map(name => [name, rate(of(row => questions.find(q => q.id === row.id)?.group === name))])),
    essentialLifts: { ...rate(of(row => row.type === 'essential')), none: rate(of(row => row.type === 'essential' && !row.truth.lifts.length)),
      some: rate(of(row => row.type === 'essential' && row.truth.lifts.length)) },
    noFinalAnswer: rows.filter(row => !row.answered).length,
    unsupportedClaims: rows.filter(row => row.unsupported).length,
    toolCalls: rows.reduce((sum, row) => sum + row.toolCalls, 0),
    toolErrors: rows.reduce((sum, row) => sum + row.toolErrors, 0),
    medianSeconds: median(rows.map(row => row.seconds)), p95Seconds: p95(rows.map(row => row.seconds)),
    failedRequests: rows.filter(row => row.failed).length
  };
}

if (process.argv.includes('--summary')) {
  const report = { model: MODEL, seed: SEED, questions: questions.length, stations: new Set(questions.map(q => q.station)).size,
    composition: made, maxPathwaysPerStation: MAX_EDGES, conditions: {} };
  for (const arm of ARMS) {
    const limit = Number(process.argv.find(arg => arg.startsWith('--limit='))?.slice(8)) || Infinity;
const file = new URL(limit < Infinity ? `smoke-${arm}${suffix}.json` : `${arm}${suffix}.json`, runs);
    if (!existsSync(file)) continue;
    const run = JSON.parse(readFileSync(file, 'utf8'));
    report.conditions[arm] = { complete: run.rows.length === questions.length, rows: run.rows.length, hardware: run.hardware,
      mcpServer: run.mcpServer, ollamaRetries: run.ollamaRetries, ...summarize(run.rows) };
  }
  writeFileSync(new URL(`docs/agent-benchmark${suffix}.json`, root), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

// ---------- Tools alone, no model ----------
if (process.argv.includes('--tools-check')) {
  const client = new Client({ name: 'switchstep-tools-check', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('scripts/mcp.mjs', root))] }));
  const call = async (name, args) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
  const lifts = list => [...(list || [])].sort().join(',');
  const wrong = [], repairStatus = {};
  for (const q of questions) {
    const base = { station: q.station, from: q.from, to: q.to };
    let ok;
    if (q.type === 'reach') {
      const out = await call('plan_step_free_transfer', { ...base, closed: q.closed });
      ok = (out.status === 'REACHABLE') === q.truth.reachable && out.currentSeconds === q.truth.seconds;
      // plan_after_repair against the oracle: its status, the time after the
      // reopening, and that no smaller set of the closed lifts restores the trip.
      const raw = snapshot.stations.find(station => station.id === q.station);
      const time = closed => distances(rawEdges(raw, closed), q.from).get(q.to) ?? null;
      const repair = await call('plan_after_repair', { ...base, closed: q.closed });
      const subsets = q.closed.reduce((all, id) => all.concat(all.map(set => [...set, id])), [[]]);
      const fewest = subsets.filter(set => time(q.closed.filter(id => !set.includes(id))) !== null).reduce((min, set) => Math.min(min, set.length), Infinity);
      const expected = q.truth.reachable ? 'NO_REPAIR_NEEDED' : time([]) === null ? 'NEVER_REACHABLE' : 'RESTORED_AFTER_REPAIR';
      repairStatus[expected] = (repairStatus[expected] || 0) + 1;
      if (repair.status !== expected) ok = false;
      if (expected === 'RESTORED_AFTER_REPAIR' && (repair.reopen.length !== fewest || repair.reopen.some(id => !q.closed.includes(id))
        || time(q.closed.filter(id => !repair.reopen.includes(id))) !== repair.secondsAfterReopening)) ok = false;
    } else if (q.type === 'repair' || q.type === 'repairSet') {
      const out = await call('choose_lift_repair', { ...base, closed: q.closed });
      ok = lifts(out.restoringLifts) === (q.type === 'repair' ? q.truth.lift : lifts(q.truth.lifts));
    } else if (q.type === 'essential') {
      const out = await call('list_essential_lifts', { ...base, closed: q.closed });
      ok = lifts(out.essentialLifts) === lifts(q.truth.lifts);
    } else {
      const out = await call('rank_critical_lifts', { station: q.station });
      ok = String((out.lifts || out.ranking || out.rows || [])[0]?.id ?? (out.lifts || out.ranking || out.rows || [])[0]?.lift) === q.truth.lift;
    }
    if (!ok) wrong.push(q.id);
  }
  await client.close();
  console.log(`Tools alone: ${questions.length - wrong.length}/${questions.length} match the oracle${wrong.length ? `; wrong: ${wrong.join(', ')}` : ''}`);
  console.log('plan_after_repair statuses checked:', JSON.stringify(repairStatus));
  process.exit(wrong.length ? 1 : 0);
}

// ---------- Run one condition ----------
const arm = process.argv.find(arg => arg.startsWith('--arm='))?.slice(6);
if (!ARMS.includes(arm)) throw new Error(`Pass --arm= one of ${ARMS.join(', ')}`);
let client = null, tools = [];
let mcpServer = null;
if (arm.startsWith('tools')) {
  let server = fileURLToPath(new URL('scripts/mcp.mjs', root));
  mcpServer = 'scripts/mcp.mjs';
  const pinned = { toolsV1: '334ee0d', toolsV2: 'e830ddd', toolsSchema: '85348c0', toolsRepair: '85348c0', toolsV3: '85348c0', toolsV4: '04d3a24', toolsV5: 'ba1505a' }[arm];
  if (pinned) {
    server = fileURLToPath(new URL(`scripts/.mcp-${pinned}.mjs`, root));
    writeFileSync(server, execFileSync('git', ['show', `${pinned}:scripts/mcp.mjs`], { cwd: fileURLToPath(root), encoding: 'utf8' }));
    mcpServer = `scripts/mcp.mjs at commit ${pinned}`;
  }
  client = new Client({ name: 'switchstep-agent-benchmark', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [server] }));
  const allowed = ['find_waypoint', 'inspect_station', 'plan_step_free_transfer', 'rank_critical_lifts',
    ...(['toolsRepair', 'toolsV3', 'toolsV4', 'toolsV5'].includes(arm) ? ['plan_after_repair'] : []),
    ...(['toolsV3', 'toolsV4', 'toolsV5'].includes(arm) ? ['choose_lift_repair', 'list_essential_lifts'] : [])];
  tools = (await client.listTools()).tools.filter(tool => allowed.includes(tool.name)).map(tool => ({
    type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.inputSchema }
  }));
}
const limit = Number(process.argv.find(arg => arg.startsWith('--limit='))?.slice(8)) || Infinity;
const file = new URL(limit < Infinity ? `smoke-${arm}${suffix}.json` : `${arm}${suffix}.json`, runs);
const previous = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
const rows = previous?.seed === SEED ? previous.rows : [];
const hardware = GPU ? (NUM_GPU < 99 ? `GPU via Ollama, ${NUM_GPU} layers on the GPU and the rest on the CPU` : 'GPU via Ollama') : `CPU only (${os.cpus()[0]?.model.trim()}), num_gpu 0`;
for (const question of questions.slice(0, limit)) {
  if (rows.some(row => row.id === question.id)) continue;
  const run = await ask(question, arm, client, tools);
  rows.push({ ...question, ...score(question, run.reply), seconds: Number(run.seconds.toFixed(1)), toolCalls: run.trace.length,
    toolErrors: run.trace.filter(item => item.error).length, ...(run.failed ? { failed: run.failed } : {}), calls: run.trace, reply: run.reply });
  const row = rows.at(-1);
  writeFileSync(file, JSON.stringify({ arm, model: MODEL, seed: SEED, hardware, mcpServer, ollamaRetries: retries,
    temperature: 0, maxToolSteps: MAX_STEPS, maxTokensPerReply: MAX_TOKENS, node: process.version, data: snapshot.source.version, rows }, null, 1) + '\n');
  console.log(`${arm} ${rows.length}/${questions.length} #${question.id} ${question.type}: ${row.correct ? '✓' : '✗'} ${row.parsed?.slice(0, 40) || ''} (${row.seconds}s, ${row.toolCalls} calls)`);
}
await client?.close();
console.log(JSON.stringify(summarize(rows), null, 2));
