import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelId } from '../../src/ai/models';

/**
 * The local AI models' files and the worker that runs them (ai/models.ts, ai/ortclient.ts), with nothing real behind
 * them: a "model" is a file of a few thousand bytes served by a stand-in for the network, the cache storage is a map
 * (or refuses, or is absent), and the worker is an object that answers at once. What is checked: how many times a
 * file is downloaded, how many bytes the download holds, what the user is told when the browser will not keep the
 * file, and when the worker is let go.
 */

type Models = typeof import('../../src/ai/models');
type Client = typeof import('../../src/ai/ortclient');
let models: Models, client: Client;

/** The size of every stand-in model file. */
const SIZE = 10_000;
const CHUNK = 1_024;

/* ---------------- the network ---------------- */
let fetched: string[];
/** how the next downloads go: the bytes sent, the length declared (null: none), a content type */
let net: { sent: number; declared: number | null; type: string };
let chunksRead: number;

function fakeFetch() {
  vi.stubGlobal('fetch', async (url: string) => {
    fetched.push(url);
    let left = net.sent;
    const reader = {
      async read() {
        if (!left) return { done: true as const, value: undefined };
        const n = Math.min(left, CHUNK);
        left -= n;
        chunksRead++;
        // (made outside the measured code's reach: see `allocated`)
        return { done: false as const, value: bytesOf(n, 7) };
      },
      async cancel() { left = 0; },
    };
    const headers = new Headers({ 'content-type': net.type });
    if (net.declared != null) headers.set('content-length', String(net.declared));
    return { ok: true, status: 200, headers, body: { getReader: () => reader, cancel: async () => {} } };
  });
}

/* ---------------- the cache storage ---------------- */
interface Stored { bytes: Uint8Array; length: string | null; pieces: Uint8Array[] }
let store: Map<string, Stored>;
/** what the next `put` does: keeps the file, refuses for want of room, refuses a stream, or takes it and keeps nothing */
let putMode: 'keep' | 'quota' | 'no-stream' | 'lose';
let puts: number;

function fakeCaches() {
  const cache = {
    match: async (url: string) => {
      const s = store.get(url);
      // (the part of a Response the code reads; the copy is made out of the measured code's reach)
      return s ? { headers: new Headers(s.length ? { 'content-length': s.length } : {}), arrayBuffer: async () => new RealU8(s.bytes).buffer } : undefined;
    },
    put: async (url: string, r: Response) => {
      puts++;
      if (putMode === 'quota') throw new DOMException('no room', 'QuotaExceededError');
      const pieces: Uint8Array[] = [];
      const reader = r.body!.getReader();
      for (;;) { const { done, value } = await reader.read(); if (done) break; pieces.push(value); }
      // (a browser that takes only whole bodies: the pieces of a stream come one megabyte at a time at most)
      if (putMode === 'no-stream' && puts === 1) throw new TypeError('streams are not supported');
      if (putMode === 'lose') return;
      const bytes = new RealU8(pieces.reduce((n, p) => n + p.length, 0));
      let off = 0;
      for (const p of pieces) { bytes.set(p, off); off += p.length; }
      store.set(url, { bytes, length: r.headers.get('content-length'), pieces });
    },
    delete: async (url: string) => store.delete(url),
  };
  vi.stubGlobal('caches', { open: async () => cache, delete: async () => { store.clear(); return true; } });
}

/* ---------------- the bytes the code under test asks for ---------------- */
const RealU8 = Uint8Array;
const bytesOf = (n: number, fill = 0) => new RealU8(n).fill(fill);
/** bytes asked for with `new Uint8Array(n)`, and bytes copied with `slice`, since the last reset */
let allocated = 0, copied = 0;
function measure() {
  allocated = 0; copied = 0;
  vi.stubGlobal('Uint8Array', new Proxy(RealU8, {
    construct(target, args, newTarget) {
      if (typeof args[0] === 'number') allocated += args[0];
      return Reflect.construct(target, args, newTarget === (globalThis as any).Uint8Array ? target : newTarget);
    },
  }));
  const u8slice = RealU8.prototype.slice, abslice = ArrayBuffer.prototype.slice;
  vi.spyOn(RealU8.prototype, 'slice').mockImplementation(function (this: Uint8Array, ...a: [number?, number?]) { const r = u8slice.apply(this, a); copied += r.length; return r; });
  vi.spyOn(ArrayBuffer.prototype, 'slice').mockImplementation(function (this: ArrayBuffer, ...a: [number?, number?]) { const r = abslice.apply(this, a as [number, number?]); copied += r.byteLength; return r; });
}

/* ---------------- the worker ---------------- */
interface FakeWorker {
  onmessage: ((e: { data: any }) => void) | null;
  onerror: ((e: { message: string }) => void) | null;
  loaded: string | null; dead: boolean;
  /** what the last load asked for: the graphics card allowed or not */
  gpuAsked: boolean | undefined;
  messages: { req: any; transfer: Transferable[] }[];
  postMessage(req: any, transfer?: Transferable[]): void;
  terminate(): void;
}
let workers: FakeWorker[];
/** how long the stand-in worker takes over a run, in ms (0: it answers in the next microtask) */
let runTakes: number;
/** models WebGPU fails for in the stand-in worker: at loading, or in their first run (then it falls back to the CPU) */
let gpuFailsAtLoad: Set<string>, gpuFailsInRun: Set<string>;

function makeWorker(): FakeWorker {
  let onGpu = true;
  const w: FakeWorker = {
    onmessage: null, onerror: null, loaded: null, dead: false, gpuAsked: undefined, messages: [],
    postMessage(req, transfer = []) {
      w.messages.push({ req, transfer });
      const answer = () => {
        if (w.dead) return;
        if (req.kind === 'load') {
          w.loaded = req.modelId; w.gpuAsked = req.gpu; onGpu = req.gpu !== false && !gpuFailsAtLoad.has(req.modelId);
          w.onmessage?.({ data: { id: req.id, ok: true, gpu: onGpu } });
        }
        else if (req.kind === 'release') { w.loaded = null; w.onmessage?.({ data: { id: req.id, ok: true } }); }
        else if (w.loaded !== req.modelId) w.onmessage?.({ data: { id: req.id, ok: false, error: `Model ${req.modelId} is not loaded` } });
        else if (onGpu && gpuFailsInRun.has(req.modelId)) { onGpu = false; w.onmessage?.({ data: { id: req.id, ok: true, gpu: false, outputs: [{ name: 'out', type: 'float32', dims: [1], data: new Float32Array([42]).buffer }] } }); }
        else w.onmessage?.({ data: { id: req.id, ok: true, gpu: onGpu, outputs: [{ name: 'out', type: 'float32', dims: [1], data: new Float32Array([42]).buffer }] } });
      };
      if (req.kind === 'run' && runTakes) setTimeout(answer, runTakes); else queueMicrotask(answer);
    },
    terminate() { w.dead = true; },
  };
  workers.push(w);
  return w;
}
const alive = () => workers.filter(w => !w.dead);
const run = (id: ModelId, signal?: AbortSignal) => client.runModel(id, [{ dims: [1], data: new Float32Array([1]) }], { signal });

let notices: number;
const url = (id: ModelId) => models.LOCAL_MODELS[id].url;
const downloads = (id: ModelId) => fetched.filter(u => u === url(id)).length;

beforeEach(async () => {
  vi.resetModules();
  fetched = []; store = new Map(); putMode = 'keep'; puts = 0; workers = []; runTakes = 0; notices = 0; chunksRead = 0;
  gpuFailsAtLoad = new Set(); gpuFailsInRun = new Set();
  net = { sent: SIZE, declared: SIZE, type: 'application/octet-stream' };
  // (what the texts' module looks at as it starts: the desktop app's page, in English)
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
  vi.stubGlobal('localStorage', { getItem: () => 'en', setItem: () => {} });
  fakeFetch();
  fakeCaches();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  models = await import('../../src/ai/models');
  client = await import('../../src/ai/ortclient');
  for (const id of models.ALL_MODEL_IDS) { models.LOCAL_MODELS[id].bytes = SIZE; models.allowDownload(id); }
  models.onModelNotSaved(() => { notices++; });
  client.setWorkerFactory(() => makeWorker() as unknown as Worker);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('a model\'s download', () => {
  it('is gathered in one buffer of the file\'s size, which the cache is given views of and the caller gets: no copies', async () => {
    measure();
    const bytes = await models.fetchModelBytes('lama');
    expect(bytes.byteLength).toBe(SIZE);
    expect(new RealU8(bytes).every(v => v === 7)).toBe(true);
    // the bytes this code asked for while SIZE bytes came: SIZE, and nothing copied
    expect({ allocated, copied }).toEqual({ allocated: SIZE, copied: 0 });
    // what the cache storage was handed are pieces of that same buffer, all of it
    const kept = store.get(url('lama'))!;
    expect(kept.pieces.length).toBeGreaterThan(0);
    expect(kept.pieces.every(p => p.buffer === bytes)).toBe(true);
    expect(kept.bytes.length).toBe(SIZE);
    expect(kept.length).toBe(String(SIZE));
    expect(notices).toBe(0);
  });

  it('is read from the cache the next time, not downloaded again', async () => {
    await models.fetchModelBytes('esrgan');
    const again = await models.fetchModelBytes('esrgan');
    expect(again.byteLength).toBe(SIZE);
    expect(downloads('esrgan')).toBe(1);
    expect(await models.isModelCached('esrgan')).toBe(true);
    expect(models.heldModels()).toEqual([]);
  });

  it('with no length declared, or more sent than declared, still ends in a buffer of the file\'s size', async () => {
    // (a model from a main branch may be half to twice the size on record; esrgan is one)
    net = { sent: 14_000, declared: null, type: 'application/octet-stream' };
    const a = await models.fetchModelBytes('esrgan');
    expect(a.byteLength).toBe(14_000);
    expect(store.get(url('esrgan'))!.bytes.length).toBe(14_000);
    net = { sent: 7_000, declared: null, type: 'application/octet-stream' };
    expect((await models.fetchModelBytes('realplksr2')).byteLength).toBe(7_000);
  });

  it('that is not the model (too long, cut short, a page) is refused and not kept; one too long is not read to its end', async () => {
    net = { sent: 1_000_000, declared: null, type: 'application/octet-stream' };
    await expect(models.fetchModelBytes('esrgan')).rejects.toThrow(/download the model/);
    // (given up at twice the size on record, not at the megabyte's end)
    expect(chunksRead).toBeLessThan(2 * SIZE / CHUNK + 2);
    net = { sent: SIZE - 100, declared: SIZE, type: 'application/octet-stream' };
    // (a run over several layers stops at it: the next one would only download it again)
    await expect(models.fetchModelBytes('lama')).rejects.toMatchObject({ message: expect.stringMatching(/download the model/), everyFile: true });
    net = { sent: SIZE, declared: SIZE, type: 'text/html' };
    await expect(models.fetchModelBytes('migan')).rejects.toThrow(/download the model/);
    expect(store.size).toBe(0);
    expect(models.heldModels()).toEqual([]);
    expect(notices).toBe(0);
  });

  it('is not started without the user\'s yes', async () => {
    vi.resetModules();
    const fresh = await import('../../src/ai/models');
    await expect(fresh.fetchModelBytes('lama')).rejects.toThrow(/not downloaded/);
    expect(fetched).toEqual([]);
  });

  it('goes to a browser that takes no stream as the whole file', async () => {
    putMode = 'no-stream';
    await models.downloadModel('isnet');
    expect(puts).toBe(2);
    expect(store.get(url('isnet'))!.bytes.length).toBe(SIZE);
    expect(notices).toBe(0);
    expect(models.heldModels()).toEqual([]);
  });
});

describe('a model the browser will not keep', () => {
  const refusals: [string, () => void][] = [
    ['no cache storage (a private window)', () => vi.stubGlobal('caches', undefined)],
    ['a cache storage that cannot be opened', () => vi.stubGlobal('caches', { open: async () => { throw new DOMException('denied', 'SecurityError'); } })],
    ['no room left for the site', () => { putMode = 'quota'; }],
    ['a storage that takes the file and keeps nothing', () => { putMode = 'lose'; }],
  ];
  for (const [name, refuse] of refusals) {
    it(`${name}: said once, and the model stays in memory instead of being downloaded again`, async () => {
      refuse();
      const first = await models.fetchModelBytes('birefnet');
      expect(first.byteLength).toBe(SIZE);
      expect(notices).toBe(1);
      expect(await models.isModelCached('birefnet')).toBe(false);
      expect(await models.isModelDownloaded('birefnet')).toBe(true);
      expect(models.heldModels()).toEqual([{ id: 'birefnet', bytes: SIZE }]);
      // again, and another model: neither a second download of the first nor a second notice
      const again = await models.fetchModelBytes('birefnet');
      expect(again.byteLength).toBe(SIZE);
      expect(again).not.toBe(first);
      await models.fetchModelBytes('isnet');
      expect([downloads('birefnet'), downloads('isnet')]).toEqual([1, 1]);
      expect(notices).toBe(1);
    });
  }

  it('a download ahead of use (the AI settings, a batch) keeps the bytes without making a copy of them', async () => {
    putMode = 'quota';
    measure();
    await models.downloadModel('lama');
    expect({ allocated, copied }).toEqual({ allocated: SIZE, copied: 0 });
    expect(models.heldModels()).toEqual([{ id: 'lama', bytes: SIZE }]);
    // the worker then gets a copy (the one in memory stays for the next time): the only one made
    await client.ensureModelLoaded('lama');
    expect(copied).toBe(SIZE);
    expect(downloads('lama')).toBe(1);
  });

  it('switching between two models downloads each once', async () => {
    vi.stubGlobal('caches', undefined);
    for (let i = 0; i < 3; i++) { await run('migan'); await run('isnet'); }
    expect([downloads('migan'), downloads('isnet')]).toEqual([1, 1]);
    expect(workers.flatMap(w => w.messages.filter(m => m.req.kind === 'load').map(m => m.req.modelId))).toEqual(['migan', 'isnet', 'migan', 'isnet', 'migan', 'isnet']);
    expect(notices).toBe(1);
  });

  it('a batch going between two models keeps both until it ends, whatever their size; afterwards the last one stays', async () => {
    putMode = 'quota';
    // (room for one model and a half: outside a batch the older of two goes)
    models.modelMemory.limit = SIZE * 1.5;
    const over = client.modelJob(['esrgan', 'birefnet']);
    await models.downloadModel('esrgan');
    await models.downloadModel('birefnet');
    for (let picture = 0; picture < 4; picture++) { await run('esrgan'); await run('birefnet'); }
    expect([downloads('esrgan'), downloads('birefnet')]).toEqual([1, 1]);
    expect(models.heldModels().map(m => m.id).sort()).toEqual(['birefnet', 'esrgan']);
    over();
    expect(models.heldModels().map(m => m.id)).toEqual(['birefnet']);
    // (the one let go is downloaded when it is next needed; the last one is not)
    await run('birefnet');
    await run('esrgan');
    expect([downloads('esrgan'), downloads('birefnet')]).toEqual([2, 1]);
  });

  it('the two largest models used in turn fit together: going between them downloads each once', async () => {
    // (the sizes on record, before this file's small ones are put in their place: LaMa's fill and BiRefNet's cut-out)
    vi.resetModules();
    const real = await import('../../src/ai/models');
    const lama = real.LOCAL_MODELS.lama.bytes, birefnet = real.LOCAL_MODELS.birefnet.bytes;
    expect(lama + birefnet).toBeLessThanOrEqual(real.modelMemory.limit);
    // the same in small: the two files and the limit a ten-thousandth of their size
    vi.stubGlobal('caches', undefined);
    models.LOCAL_MODELS.lama.bytes = Math.round(lama / 10_000);
    models.LOCAL_MODELS.birefnet.bytes = Math.round(birefnet / 10_000);
    models.modelMemory.limit = real.modelMemory.limit / 10_000;
    const sizes: Record<string, number> = { [url('lama')]: models.LOCAL_MODELS.lama.bytes, [url('birefnet')]: models.LOCAL_MODELS.birefnet.bytes };
    const order: ModelId[] = ['lama', 'birefnet', 'lama', 'birefnet', 'lama'];
    for (const id of order) { net = { sent: sizes[url(id)], declared: sizes[url(id)], type: 'application/octet-stream' }; await run(id); }
    expect([downloads('lama'), downloads('birefnet')]).toEqual([1, 1]);
    expect(models.heldModels().map(m => m.id).sort()).toEqual(['birefnet', 'lama']);
    expect([models.wasDroppedForRoom('lama'), models.wasDroppedForRoom('birefnet')]).toEqual([false, false]);
    expect(notices).toBe(1);
  });

  it('a model that had to make room for others is known as such until it is downloaded again', async () => {
    vi.stubGlobal('caches', undefined);
    models.modelMemory.limit = SIZE * 1.5;
    await models.downloadModel('migan');
    await models.downloadModel('isnet');
    // (the question before its next download says why it is downloaded again: ui/modeldownload.ts)
    expect([models.wasDroppedForRoom('migan'), models.wasDroppedForRoom('isnet')]).toEqual([true, false]);
    expect(await models.isModelDownloaded('migan')).toBe(false);
    await models.downloadModel('migan');
    expect([models.wasDroppedForRoom('migan'), models.wasDroppedForRoom('isnet')]).toEqual([false, true]);
    expect(downloads('migan')).toBe(2);
    // one deleted by the user is not one that made room
    await client.removeLocalModel('migan');
    expect(models.wasDroppedForRoom('migan')).toBe(false);
  });

  it('earlier models stay while they fit together, the most recently used the longest', async () => {
    vi.stubGlobal('caches', undefined);
    models.modelMemory.limit = SIZE * 2;
    await models.downloadModel('esrgan');
    await models.downloadModel('isnet');
    // (used again: now the most recent)
    await models.fetchModelBytes('esrgan');
    await models.downloadModel('migan');
    expect(models.heldModels().map(m => m.id)).toEqual(['esrgan', 'migan']);
    models.modelMemory.limit = 0;
    await models.downloadModel('lama');
    expect(models.heldModels().map(m => m.id)).toEqual(['lama']);
  });

  it('deleting the model, or clearing the cache, lets its bytes go', async () => {
    putMode = 'quota';
    await run('migan');
    await client.removeLocalModel('migan');
    expect(models.heldModels()).toEqual([]);
    expect(await models.isModelDownloaded('migan')).toBe(false);
    // (nothing was at work: the worker went with the model)
    expect(alive()).toEqual([]);
    await run('migan');
    expect(downloads('migan')).toBe(2);
    await client.purgeLocalModels();
    expect(models.heldModels()).toEqual([]);
    expect(alive()).toEqual([]);
  });
});

describe('the worker with the loaded model', () => {
  it('gets the model\'s bytes handed over, not copied', async () => {
    measure();
    await client.ensureModelLoaded('lama');
    const load = workers[0].messages[0];
    expect(load.req.kind).toBe('load');
    expect(load.transfer).toEqual([load.req.bytes]);
    expect(load.req.bytes.byteLength).toBe(SIZE);
    // (the buffer the download was gathered in: the cache was given pieces of it)
    expect(store.get(url('lama'))!.pieces[0].buffer).toBe(load.req.bytes);
    expect({ allocated, copied }).toEqual({ allocated: SIZE, copied: 0 });
  });

  it('is let go after a while without use, and started again from the cache by the next use', async () => {
    vi.useFakeTimers();
    expect((await run('lama'))[0].data[0]).toBe(42);
    expect(client.loadedModelId()).toBe('lama');
    await vi.advanceTimersByTimeAsync(client.MODEL_IDLE_MS - 1);
    expect(alive().length).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(alive().length).toBe(0);
    expect(client.loadedModelId()).toBeNull();
    // the next use: a new worker, the model loaded again, nothing downloaded
    expect((await run('lama'))[0].data[0]).toBe(42);
    expect(workers.length).toBe(2);
    expect(workers[1].loaded).toBe('lama');
    expect(downloads('lama')).toBe(1);
  });

  it('every use starts the wait anew', async () => {
    vi.useFakeTimers();
    await run('esrgan');
    await vi.advanceTimersByTimeAsync(client.MODEL_IDLE_MS - 1000);
    await run('esrgan');
    await vi.advanceTimersByTimeAsync(client.MODEL_IDLE_MS - 1000);
    expect(alive().length).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(alive().length).toBe(0);
    expect(workers.length).toBe(1);
  });

  it('is never let go in the middle of a run, however long it takes', async () => {
    vi.useFakeTimers();
    await client.ensureModelLoaded('lama');
    runTakes = client.MODEL_IDLE_MS * 3;
    const result = run('lama');
    await vi.advanceTimersByTimeAsync(client.MODEL_IDLE_MS * 2);
    expect(alive().length).toBe(1);
    await vi.advanceTimersByTimeAsync(client.MODEL_IDLE_MS);
    expect((await result)[0].data[0]).toBe(42);
    expect(workers.length).toBe(1);
    // (idle from the answer on)
    await vi.advanceTimersByTimeAsync(client.MODEL_IDLE_MS - 1);
    expect(alive().length).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(alive().length).toBe(0);
  });

  it('is kept through a batch, whatever the pauses between its pictures, and let go a while after it', async () => {
    vi.useFakeTimers();
    const over = client.modelJob(['isnet']);
    await run('isnet');
    await vi.advanceTimersByTimeAsync(client.MODEL_IDLE_MS * 4);
    expect(alive().length).toBe(1);
    await run('isnet');
    over();
    over();
    await vi.advanceTimersByTimeAsync(client.MODEL_IDLE_MS - 1);
    expect(alive().length).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(alive().length).toBe(0);
    expect(workers.length).toBe(1);
  });

  it('a request at the moment it is let go is answered by a new worker; the old one has no say any more', async () => {
    vi.useFakeTimers();
    await run('lama');
    const old = workers[0];
    // the wait ends and the next request is made in the same turn
    vi.advanceTimersByTime(client.MODEL_IDLE_MS);
    expect(old.dead).toBe(true);
    const result = run('lama');
    await vi.advanceTimersByTimeAsync(0);
    expect(workers.length).toBe(2);
    // the old worker's last words (a late answer, the error of its ending) reach no one
    const errors: unknown[] = [];
    result.catch(e => errors.push(e));
    old.onerror?.({ message: 'worker terminated' });
    old.onmessage?.({ data: { id: 1, ok: false, error: 'late' } });
    expect((await result)[0].data[0]).toBe(42);
    expect(errors).toEqual([]);
    expect(workers[1].dead).toBe(false);
    expect(client.loadedModelId()).toBe('lama');
    // never two at once
    expect(alive().length).toBe(1);
  });

  it('Cancel stops a run at once, and the next use works', async () => {
    vi.useFakeTimers();
    await client.ensureModelLoaded('lama');
    runTakes = 60_000;
    const ac = new AbortController();
    const result = run('lama', ac.signal);
    const failed = result.then(() => null, e => e);
    await vi.advanceTimersByTimeAsync(1000);
    ac.abort();
    expect(client.isAbortError(await failed)).toBe(true);
    expect(alive().length).toBe(0);
    // (the cancelled run's answer never comes; no wait is left over from it)
    await vi.advanceTimersByTimeAsync(client.MODEL_IDLE_MS * 2);
    runTakes = 0;
    expect((await run('lama'))[0].data[0]).toBe(42);
    expect(alive().length).toBe(1);
    expect(downloads('lama')).toBe(1);
  });

  it('a model WebGPU failed for is loaded for the processor after the worker was let go, not tried on the card again', async () => {
    vi.useFakeTimers();
    gpuFailsAtLoad.add('lama');
    gpuFailsInRun.add('isnet');
    await run('lama');
    expect(workers[0].gpuAsked).toBe(true);
    await run('isnet');
    await run('migan');
    await vi.advanceTimersByTimeAsync(client.MODEL_IDLE_MS);
    expect(alive().length).toBe(0);
    // a new worker knows nothing of the failures: it is told
    const asked = async (id: ModelId) => { await run(id); return workers.at(-1)!.gpuAsked; };
    expect(await asked('lama')).toBe(false);
    expect(await asked('isnet')).toBe(false);
    // (a model the card works for is still given to it)
    expect(await asked('migan')).toBe(true);
    expect(workers.length).toBe(2);
  });

  it('a worker that fails is replaced on the next use, and its error is that run\'s only', async () => {
    await client.ensureModelLoaded('migan');
    runTakes = 50;
    const result = run('migan').then(() => null, e => e);
    await Promise.resolve();
    workers[0].onerror?.({ message: 'out of memory' });
    expect((await result).message).toBe('out of memory');
    expect(alive().length).toBe(0);
    runTakes = 0;
    expect((await run('migan'))[0].data[0]).toBe(42);
  });
});
