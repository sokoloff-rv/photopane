/**
 * Tools hidden from the toolbar (a right click on a button → Hide Tool): what is left on it and what is remembered.
 * Kept apart from the toolbar itself so that it can be tested without the editor.
 */

/** The tools that start a group of the toolbar (a separator goes before each one but the first). */
export const TOOL_GROUP_STARTS = ['move', 'marquee', 'crop', 'eyedropper', 'gradient', 'blur', 'dodge', 'text', 'hand'];

/** The tool that cannot be hidden: the toolbar always keeps at least this one. */
export const ALWAYS_SHOWN = 'move';

/**
 * The hidden tools remembered in the settings (`settings.hiddenTools`), as far as this version knows them: only the
 * ids of its tools (another version's are ignored), each once, never the one that is always shown.
 */
export function parseHiddenTools(raw: unknown, ids: readonly string[]): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const id of raw) if (typeof id === 'string' && ids.includes(id) && id !== ALWAYS_SHOWN && !out.includes(id)) out.push(id);
  return out;
}

/**
 * What the toolbar shows, in order: the visible tools' ids and '-' between groups. A group whose tools are all
 * hidden leaves nothing; there is never a separator at the start, at the end or two in a row.
 */
export function toolbarItems(ids: readonly string[], hidden: ReadonlySet<string> | readonly string[]): string[] {
  const off = new Set(hidden);
  const out: string[] = [];
  let sep = false;
  for (const id of ids) {
    if (TOOL_GROUP_STARTS.includes(id) && out.length) sep = true;
    if (off.has(id)) continue;
    if (sep) { out.push('-'); sep = false; }
    out.push(id);
  }
  return out;
}
