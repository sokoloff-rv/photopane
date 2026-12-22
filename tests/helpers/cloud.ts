/**
 * The cloud AI services stood in for in the unit tests: nothing goes to the network. `network` answers each request in
 * turn as told and keeps what was sent; pictures are the in-memory ones (tests/helpers/fakecanvas.ts), whose files hold
 * only their size.
 */
import { vi } from 'vitest';
import { standInSize } from './fakecanvas';
import type { CloudCall } from '../../src/ai/cloudservice';

export interface Sent { url: string; method: string; headers: Record<string, string>; body: any; init: RequestInit }
/** an answer: a JSON body, or a text one, with its status; `cut`: the connection is lost while the body comes; 'offline': the service cannot be reached */
export type Answer = 'offline' | { status?: number; json?: unknown; text?: string; blob?: Blob; headers?: Record<string, string>; cut?: boolean };

export function network(...answers: Answer[]): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    sent.push({ url, method: init.method ?? 'GET', headers: { ...(init.headers as Record<string, string>) }, body: init.body, init });
    const a = answers.shift();
    if (!a) throw new Error(`a request too many: ${url}`);
    if (a === 'offline') throw new TypeError('Failed to fetch');
    const status = a.status ?? 200, text = a.json !== undefined ? JSON.stringify(a.json) : a.text ?? '';
    return {
      ok: status < 300, status, statusText: '', headers: new Headers(a.headers),
      text: async () => { if (a.cut) throw new TypeError('network error'); return text; }, blob: async () => a.blob ?? new Blob([text]),
    };
  });
  return sent;
}

/** A call with a key of no service, and what it was told was charged. */
export function calling(signal?: AbortSignal): CloudCall & { spent: number[] } {
  const spent: number[] = [];
  return { key: 'a-test-key', signal, charged: n => { spent.push(n); }, spent };
}

export function picture(w: number, h: number, at?: (x: number, y: number) => number[]): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d')!;
  if (!at) { g.fillStyle = '#336699'; g.fillRect(0, 0, w, h); return c; }
  const img = new ImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) img.data.set(at(x, y), (y * w + x) * 4);
  g.putImageData(img, 0, 0);
  return c;
}

/** The size of the picture in a file that was sent. */
export const sizeOf = async (b: Blob) => { const { w, h } = standInSize(new Uint8Array(await b.arrayBuffer())); return [w, h]; };
export const sizeOf64 = (s: string) => { const { w, h } = standInSize(Uint8Array.from(atob(s), c => c.charCodeAt(0))); return [w, h]; };

/** (the real one, taken before a test puts its own clock in: a file is read by the DOM's stand-in in its own time) */
const turn = setImmediate;
/** How a promise ended, once the waits in it (on the test's clock) are over. */
export async function settled<T>(p: Promise<T>): Promise<{ ok?: T; error?: any }> {
  let out: { ok?: T; error?: any } | null = null;
  p.then(ok => { out = { ok }; }, error => { out = { error }; });
  for (let i = 0; i < 20_000 && !out; i++) { await vi.advanceTimersByTimeAsync(500); await new Promise(r => turn(r)); }
  if (!out) throw new Error('never settled');
  return out;
}
