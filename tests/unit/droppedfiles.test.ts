// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Files dropped into the desktop app's window (io/desktop.ts): the page is handed them without their paths and asks
 * the app for those (main.rs), so that the documents opened from them save back into the same files. On Windows by a
 * message through WebView2, answered with an event; on macOS by a command that reads them from the drag. The app's side
 * is stood in for here.
 */

vi.mock('../../src/io/files', () => ({ openFiles: vi.fn() }));

const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const w = window as any;

/** What the page asked the app: the messages with the names of the files they carry, the commands. */
let asked: unknown[];
let listeners: Map<number, (e: unknown) => void>;
/** The app's "dropped-files" event, to whoever listens. */
const tell = (n: number, paths: unknown) => { for (const f of [...listeners.values()]) f({ event: 'dropped-files', id: 1, payload: [n, paths] }); };

/** `message`: what the app does with a message (none: a WebView2 without such messages); `dragged`: what the command gives. */
function runIn(userAgent: string, o: { message?: (text: string, files: File[]) => void; dragged?: () => unknown }) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  const callbacks = new Map<number, (e: unknown) => void>();
  let ids = 0;
  w.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
    transformCallback: (f: (e: unknown) => void) => { callbacks.set(++ids, f); return ids; },
    invoke: async (cmd: string, args: { handler?: number }) => {
      if (cmd === 'plugin:event|listen') { listeners.set(args.handler!, callbacks.get(args.handler!)!); return args.handler; }
      if (cmd.startsWith('plugin:event')) return undefined;
      asked.push(cmd);
      return o.dragged?.();
    },
  };
  w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: (_event: string, id: number) => { listeners.delete(id); } };
  const post = o.message;
  w.chrome = { webview: post ? { postMessageWithAdditionalObjects: (text: string, files: File[]) => { asked.push([text, ...files.map(f => f.name)]); post(text, files); } } : {} };
}
const files = (...names: string[]) => names.map(n => new File(['x'], n));
const number = (text: string) => Number(/^dropped-files:(\d+)$/.exec(text)![1]);

let droppedHandles: typeof import('../../src/io/desktop').droppedHandles;
beforeEach(async () => {
  asked = [];
  listeners = new Map();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  ({ droppedHandles } = await import('../../src/io/desktop'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const k of ['__TAURI_INTERNALS__', '__TAURI_EVENT_PLUGIN_INTERNALS__', 'chrome']) delete w[k];
});

describe('in the Windows app, dropped files', () => {
  it('are asked about in one text message with all of them, and get their paths in their places', async () => {
    runIn(WINDOWS, { message: text => queueMicrotask(() => tell(number(text), ['C:\\Мои фото, 2026\\a.psd', null, '\\\\nas\\pics\\c.png'])) });
    expect(await droppedHandles(files('a.psd', 'web.png', 'c.png'))).toEqual([
      { tauriPath: 'C:\\Мои фото, 2026\\a.psd', name: 'a.psd' }, null, { tauriPath: '\\\\nas\\pics\\c.png', name: 'c.png' },
    ]);
    expect(asked).toEqual([[expect.stringMatching(/^dropped-files:\d+$/), 'a.psd', 'web.png', 'c.png']]);
    // (nothing left listening)
    expect(listeners.size).toBe(0);
  });

  it('are not mixed up with those of the drop before, whose answer comes late', async () => {
    const drops: number[] = [];
    runIn(WINDOWS, { message: text => { drops.push(number(text)); } });
    const first = droppedHandles(files('a.png')), second = droppedHandles(files('a.png'));
    await vi.waitFor(() => expect(drops).toHaveLength(2));
    tell(drops[1], ['C:\\second\\a.png']);
    tell(drops[0], ['C:\\first\\a.png']);
    expect(await first).toEqual([{ tauriPath: 'C:\\first\\a.png', name: 'a.png' }]);
    expect(await second).toEqual([{ tauriPath: 'C:\\second\\a.png', name: 'a.png' }]);
  });

  it('get their paths from a disk that takes seconds to answer', async () => {
    vi.useFakeTimers();
    let n = 0;
    runIn(WINDOWS, { message: text => { n = number(text); } });
    const slow = droppedHandles(files('a.png'));
    await vi.waitFor(() => expect(n).toBeGreaterThan(0));
    await vi.advanceTimersByTimeAsync(7000);
    tell(n, ['Z:\\pics\\a.png']);
    expect(await slow).toEqual([{ tauriPath: 'Z:\\pics\\a.png', name: 'a.png' }]);
  });

  it('open without their paths where no answer comes, the message is refused, or WebView2 has no such messages', async () => {
    vi.useFakeTimers();
    let sent = false;
    runIn(WINDOWS, { message: () => { sent = true; } });
    const silent = droppedHandles(files('a.png'));
    await vi.waitFor(() => expect(sent).toBe(true));
    await vi.advanceTimersByTimeAsync(8000);
    expect(await silent).toEqual([]);
    expect(listeners.size).toBe(0);
    // (WebView2 takes no file that is not on the disk)
    runIn(WINDOWS, { message: () => { throw new TypeError('additional File object is not a file on the disk'); } });
    expect(await droppedHandles(files('a.png'))).toEqual([]);
    expect(listeners.size).toBe(0);
    runIn(WINDOWS, {});
    expect(await droppedHandles(files('a.png'))).toEqual([undefined]);
  });
});

describe('in the macOS app, dropped files', () => {
  it('get the paths the app reads from the drag, a letter with its accent apart or not', async () => {
    runIn(MAC, { dragged: () => ['/Users/me/Cafe\u0301.psd', '/Users/me/b.png'] });
    expect(await droppedHandles(files('Caf\u00e9.psd', 'b.png'))).toEqual([
      { tauriPath: '/Users/me/Cafe\u0301.psd', name: 'Caf\u00e9.psd' }, { tauriPath: '/Users/me/b.png', name: 'b.png' },
    ]);
    expect(asked).toEqual(['dragged_files']);
  });

  it('never get the path of another file: Ctrl+S would write over it', async () => {
    runIn(MAC, { dragged: () => ['/Users/me/b.png', '/Users/me/a.png', 'c.png', '/Users/me/xd.png', 5] });
    expect(await droppedHandles(files('a.png', 'b.png', 'c.png', 'd.png', 'e.png', 'f.png'))).toEqual(Array(6).fill(undefined));
  });

  it('are no files of the user\'s where none are told, as of a picture dragged out of a page', async () => {
    runIn(MAC, { dragged: () => [] });
    expect(await droppedHandles(files('a.png', 'b.png'))).toEqual([null, null]);
    runIn(MAC, { dragged: () => ['/Users/me/a.png', null] });
    expect(await droppedHandles(files('a.png', 'b.png'))).toEqual([{ tauriPath: '/Users/me/a.png', name: 'a.png' }, null]);
  });

  it('open without them, whose they are not known, on Linux and where the app fails to tell', async () => {
    runIn(LINUX, { dragged: () => [] });
    expect(await droppedHandles(files('a.png'))).toEqual([undefined]);
    runIn(MAC, { dragged: () => { throw new Error('no pasteboard'); } });
    expect(await droppedHandles(files('a.png'))).toEqual([]);
    // (nor are they waited for for ever: the editor is held meanwhile)
    vi.useFakeTimers();
    runIn(MAC, { dragged: () => new Promise(() => {}) });
    const silent = droppedHandles(files('a.png'));
    await vi.waitFor(() => expect(asked).toHaveLength(3));
    await vi.advanceTimersByTimeAsync(8000);
    expect(await silent).toEqual([]);
  });
});
