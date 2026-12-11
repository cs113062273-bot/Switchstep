// Private subprocess: the parent passes a temporary copy of the read-only
// store. Exiting releases the native database handles before cleanup.
import { readFileSync } from 'node:fs';
import { nativeGraph } from './native.mjs';
import { contextGraph, writeJourney } from '../src/journey-context.js';

const { graph, state, plan } = JSON.parse(readFileSync(0, 'utf8'));
const temporary = nativeGraph(process.argv[2]);
temporary.connection.begin();
let context;
try {
  writeJourney(temporary.query, state, plan);
  context = contextGraph(temporary.query, graph, state);
} finally {
  temporary.connection.rollback();
}
process.stdout.write(JSON.stringify(context));
