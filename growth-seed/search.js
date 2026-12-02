// Parallel seed search over [start, end) with a pool of workers pulling blocks from a queue.
//
//   import { searchSeeds, compileEngine } from './search.js';
//   const module = await compileEngine();                     // once per page
//   const r = await searchSeeds({ module, dataset, request, threads: navigator.hardwareConcurrency,
//                                 onProgress: p => ..., signal });
//   r = { seeds: number[], scanned, total, passed, complete, stoppedAtLimit, seconds }

const SEED_SPACE = 2 ** 31;

/** Compile the wasm once; the Module is shared with every worker. */
export async function compileEngine(url = new URL('./pkg/fe18_growth_wasm_bg.wasm', import.meta.url)) {
  if (WebAssembly.compileStreaming) {
    try { return await WebAssembly.compileStreaming(fetch(url)); } catch { /* wrong MIME etc: fall back */ }
  }
  return WebAssembly.compile(await (await fetch(url)).arrayBuffer());
}

/** Default (browser) worker factory -> { post, onMessage, terminate } */
export function browserWorker() {
  const w = new Worker(new URL('./search-worker.js', import.meta.url), { type: 'module' });
  return {
    post: (m, t) => w.postMessage(m, t ?? []),
    onMessage: fn => { w.onmessage = e => fn(e.data); w.onerror = e => fn({ kind: 'error', message: e.message || 'worker error' }); },
    terminate: () => w.terminate(),
  };
}

export function searchSeeds({
  module, dataset, request,
  threads = (globalThis.navigator?.hardwareConcurrency ?? 4),
  start = 0, end = SEED_SPACE,
  blockSize = 1 << 20,
  maxMatches = 65536,
  onProgress, signal,
  createWorker = browserWorker,
}) {
  const total = end - start;
  const t0 = performance.now();
  return new Promise((resolve, reject) => {
    const pool = [];
    const seeds = [];
    let next = start, scanned = 0, passed = 0, busy = 0, done = false, stoppedAtLimit = false;

    const finish = err => {
      if (done) return;
      done = true;
      pool.forEach(w => w.terminate());
      signal?.removeEventListener('abort', onAbort);
      if (err) return reject(err);
      seeds.sort((a, b) => a - b);
      resolve({ seeds, scanned, total, passed, complete: scanned === total, stoppedAtLimit,
                seconds: (performance.now() - t0) / 1000 });
    };
    const onAbort = () => finish(Object.assign(new Error('search aborted'), { name: 'AbortError' }));
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort);

    const feed = w => {
      if (done) return;
      if (next >= end || seeds.length >= maxMatches) {
        stoppedAtLimit ||= seeds.length >= maxMatches && next < end;
        if (--busy === 0) finish();
        return;
      }
      const count = Math.min(blockSize, end - next);
      w.post({ kind: 'scan', start: next, count });
      next += count;
    };

    const n = Math.max(1, Math.min(threads, Math.ceil(total / blockSize)));
    for (let i = 0; i < n; i++) {
      const w = createWorker();
      pool.push(w);
      busy++;
      w.onMessage(m => {
        if (done) return;
        if (m.kind === 'ready') feed(w);
        else if (m.kind === 'block') {
          for (const s of m.seeds) seeds.push(s);
          scanned += m.count;
          passed += m.passed;
          onProgress?.({ scanned, total, found: seeds.length, seconds: (performance.now() - t0) / 1000 });
          feed(w);
        } else if (m.kind === 'error') finish(new Error(m.message));
      });
      w.post({ kind: 'init', module, dataset, request });
    }
  });
}
