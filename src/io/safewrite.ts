/**
 * Desktop app (Tauri): a file written whole or not at all. The data goes into a temporary file in the same folder,
 * which then takes the file's place (a rename replaces an existing file); a write that fails (a full disk, a drive
 * pulled out) leaves the file as it was, and the temporary one is removed.
 */
export async function writeFileSafely(path: string, data: Uint8Array) {
  const fs = await import('@tauri-apps/plugin-fs');
  // (next to the file: a rename within one folder never copies; the random part keeps it from meeting another file)
  const tmp = `${path}.${Math.random().toString(36).slice(2, 10)}.tmp`;
  try {
    await fs.writeFile(tmp, data);
    // (on Windows an antivirus or the search indexer may hold a file just written for a moment: tried twice more)
    for (let tries = 0; ; tries++) {
      try { await fs.rename(tmp, path); break; }
      catch (e) { if (tries >= 2) throw e; await new Promise(r => setTimeout(r, 150)); }
    }
  } catch (e) {
    await fs.remove(tmp).catch(() => {});
    throw e;
  }
}
