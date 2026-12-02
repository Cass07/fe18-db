// Seed-search worker (browser module Worker, or Node worker_threads).
// messages in : { kind: 'init', module: WebAssembly.Module, dataset: string, request }
//               { kind: 'scan', start, count }
// messages out: { kind: 'ready' } | { kind: 'block', start, count, seeds: Uint32Array, passed } | { kind: 'error', message }
import { initSync, Engine } from './pkg/fe18_growth_wasm.js';

let post, session = null, passedSoFar = 0;

function handle(msg) {
  try {
    if (msg.kind === 'init') {
      initSync({ module: msg.module });
      session = new Engine(msg.dataset).createSearch(msg.request);
      post({ kind: 'ready' });
    } else if (msg.kind === 'scan') {
      const seeds = session.scan(msg.start, msg.count);
      const passed = session.passed - passedSoFar;
      passedSoFar = session.passed;
      post({ kind: 'block', start: msg.start, count: msg.count, seeds, passed }, [seeds.buffer]);
    }
  } catch (e) {
    post({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
  }
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  post = (m, t) => self.postMessage(m, t ?? []);
  self.onmessage = e => handle(e.data);
} else {
  const { parentPort } = await import('node:worker_threads');
  post = (m, t) => parentPort.postMessage(m, t ?? []);
  parentPort.on('message', handle);
}
