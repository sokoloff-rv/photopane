import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The desktop app's file system, stood in for by a map of paths. */
const disk = new Map<string, string>();
const fail = { write: false, renames: 0 };
const calls: string[] = [];

vi.mock('@tauri-apps/plugin-fs', () => ({
  writeFile: async (path: string, data: Uint8Array) => {
    calls.push('write');
    if (fail.write) { disk.set(path, 'half'); throw new Error('disk full'); }
    disk.set(path, new TextDecoder().decode(data));
  },
  rename: async (from: string, to: string) => {
    calls.push('rename');
    if (fail.renames > 0) { fail.renames--; throw new Error('file is in use'); }
    disk.set(to, disk.get(from)!); disk.delete(from);
  },
  remove: async (path: string) => { calls.push('remove'); disk.delete(path); },
}));

import { writeFileSafely } from '../../src/io/safewrite';

const data = new TextEncoder().encode('new');
const FILE = 'C:\\Photos\\photo.jpg';

beforeEach(() => { disk.clear(); disk.set(FILE, 'old'); fail.write = false; fail.renames = 0; calls.length = 0; });

describe('a file written whole or not at all (the desktop app)', () => {
  it('writes a temporary file next to the target, then puts it in its place', async () => {
    let tmp = '';
    const fs = await import('@tauri-apps/plugin-fs');
    const write = vi.spyOn(fs, 'writeFile');
    await writeFileSafely(FILE, data);
    tmp = write.mock.calls[0][0] as string;
    write.mockRestore();
    expect(tmp).toMatch(/^C:\\Photos\\photo\.jpg\.[a-z0-9]+\.tmp$/);
    expect(calls).toEqual(['write', 'rename']);
    expect([...disk]).toEqual([[FILE, 'new']]);
  });

  it('leaves the original as it was when the write fails, and removes the temporary file', async () => {
    fail.write = true;
    await expect(writeFileSafely(FILE, data)).rejects.toThrow('disk full');
    expect([...disk]).toEqual([[FILE, 'old']]);
    expect(calls).toEqual(['write', 'remove']);
  });

  it('tries the rename again when the file is held for a moment', async () => {
    fail.renames = 2;
    await writeFileSafely(FILE, data);
    expect(calls).toEqual(['write', 'rename', 'rename', 'rename']);
    expect([...disk]).toEqual([[FILE, 'new']]);
  });

  it('gives up after three tries, the original still as it was', async () => {
    fail.renames = 5;
    await expect(writeFileSafely(FILE, data)).rejects.toThrow('file is in use');
    expect(calls).toEqual(['write', 'rename', 'rename', 'rename', 'remove']);
    expect([...disk]).toEqual([[FILE, 'old']]);
  });
});
