/**
 * The installed web version (the browser's «Install PhotoPane», with the app manifest vite-webpage.ts writes): images
 * opened from the system with it (a double click, «Open with») come through the browser's launch queue, the first
 * ones as it starts and later ones into the open window. They open as documents, as File → Open's do, and Save
 * writes back to the same file (the browser asks first, io/files.ts). While a window is open they wait, as in the
 * desktop app: the tab of the very file may be closing.
 *
 * The desktop app opens files from the system itself (io/desktop.ts).
 */
import { openFiles, type PickedFile } from './files';
import { windowsClosed } from '../ui/dialog';

interface LaunchParams { files?: readonly { getFile(): Promise<File> }[] }
interface LaunchQueue { setConsumer(consumer: (params: LaunchParams) => void): void }

export function initLaunchQueue() {
  if ((window as any).__TAURI_INTERNALS__) return;
  const queue = (window as any).launchQueue as LaunchQueue | undefined;
  if (!queue?.setConsumer) return;
  queue.setConsumer(async params => {
    if (!params.files?.length) return;
    await windowsClosed();
    const items: PickedFile[] = [];
    for (const handle of params.files) {
      try { items.push({ file: await handle.getFile(), handle }); }
      catch (e) { console.warn('PhotoPane: cannot open a launched file', e); }
    }
    if (items.length) await openFiles(items, 'open');
  });
}
