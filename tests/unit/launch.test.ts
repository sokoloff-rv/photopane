// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The installed web version opens the images given to it by the system (io/launch.ts): the browser's launch queue
 * hands over file handles, and they open as documents that save back to the same files. The desktop app opens files
 * from the system itself and leaves the queue alone.
 */

const openFiles = vi.fn(async (_items: unknown, _mode: string) => {});
vi.mock('../../src/io/files', () => ({ openFiles }));

/** A launch queue as the browser has it; `launch` hands over files as an opening from the system does. */
function queue() {
  let consumer: ((params: { files?: unknown[] }) => Promise<void>) | null = null;
  (window as any).launchQueue = { setConsumer: vi.fn((c: typeof consumer) => { consumer = c; }) };
  return { set: () => !!consumer, launch: (files?: unknown[]) => consumer!({ files }) };
}
const handle = (name: string) => ({ name, getFile: async () => new File(['x'], name) });

beforeEach(() => { openFiles.mockClear(); });
afterEach(() => {
  delete (window as any).launchQueue;
  delete (window as any).__TAURI_INTERNALS__;
});

describe('files opened with the installed web version', () => {
  it('open as documents that keep their files, one opening after another', async () => {
    const q = queue();
    const { initLaunchQueue } = await import('../../src/io/launch');
    initLaunchQueue();
    expect(q.set()).toBe(true);

    const a = handle('a.psd'), b = handle('b.png');
    await q.launch([a, b]);
    expect(openFiles).toHaveBeenCalledTimes(1);
    const [items, mode] = openFiles.mock.calls[0] as [{ file: File; handle: unknown }[], string];
    expect(mode).toBe('open');
    expect(items.map(i => [i.file.name, i.handle])).toEqual([['a.psd', a], ['b.png', b]]);

    // a later opening, into the window already open
    await q.launch([handle('c.jpg')]);
    expect(openFiles).toHaveBeenCalledTimes(2);
  });

  it('wait until no window is open, and are asked for only then: a tab of theirs may be closing, its file being written', async () => {
    const q = queue();
    const { initLaunchQueue } = await import('../../src/io/launch');
    const { holdDialog } = await import('../../src/ui/dialog');
    initLaunchQueue();
    const release = holdDialog(), getFile = vi.fn(handle('a.psd').getFile);
    const opened = q.launch([{ name: 'a.psd', getFile }]);
    await new Promise(r => setTimeout(r, 300));
    expect(getFile).not.toHaveBeenCalled();
    release();
    await opened;
    expect((openFiles.mock.calls[0][0] as { file: File }[]).map(i => i.file.name)).toEqual(['a.psd']);
  });

  it('skip a file that cannot be read, and open nothing when nothing is given', async () => {
    const q = queue();
    const { initLaunchQueue } = await import('../../src/io/launch');
    initLaunchQueue();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await q.launch([{ getFile: async () => { throw new Error('gone'); } }, handle('ok.png')]);
    expect((openFiles.mock.calls[0][0] as { file: File }[]).map(i => i.file.name)).toEqual(['ok.png']);
    await q.launch([]);
    await q.launch(undefined);
    expect(openFiles).toHaveBeenCalledTimes(1);
  });

  it('are left to the desktop app itself, and a browser without the launch queue is fine', async () => {
    const { initLaunchQueue } = await import('../../src/io/launch');
    const q = queue();
    (window as any).__TAURI_INTERNALS__ = {};
    initLaunchQueue();
    expect(q.set()).toBe(false);
    delete (window as any).__TAURI_INTERNALS__;
    delete (window as any).launchQueue;
    expect(() => initLaunchQueue()).not.toThrow();
  });
});
