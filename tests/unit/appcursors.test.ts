// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The pointers on a scaled screen in the macOS and Linux apps (ui/cursors.ts). The app's side, the screen's scale and
 * the drawing of pictures are stood in for; the pictures themselves are looked at in tests/e2e/app-cursors.spec.ts.
 */

const w = window as any;
let scaled: { matches: boolean; tell?: () => void };
let draws: boolean;

/** The page starts in the app on this system (none: the web version), the app telling this version of the web view. */
async function start(platform: string | null, version?: string) {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform ?? 'MacIntel');
  if (platform) w.__TAURI_INTERNALS__ = { invoke: async (cmd: string) => { if (cmd !== 'web_view_version' || !version) throw new Error('no such command'); return version; } };
  const cursors = await import('../../src/ui/cursors');
  cursors.initCursors();
  return cursors;
}
const variable = (name: string) => document.documentElement.style.getPropertyValue('--cursor-' + name);
const settled = () => new Promise(r => setTimeout(r, 20));

beforeEach(() => {
  vi.resetModules();
  document.documentElement.removeAttribute('style');
  scaled = { matches: true };
  draws = true;
  vi.stubGlobal('matchMedia', () => ({ get matches() { return scaled.matches; }, addEventListener: (_: string, f: () => void) => { scaled.tell = f; } }));
  vi.stubGlobal('Image', class { src = ''; width = 24; height = 24; decode = async () => { if (!draws) throw new Error('not drawn'); }; });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: () => {} } as any);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement) { return `data:image/png;base64,${this.width}x${this.height}`; });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); delete w.__TAURI_INTERNALS__; });

describe('in the Linux app on a scaled screen', () => {
  it('the system\'s pointers stand in until WebKitGTK 2.54.3, which draws PhotoPane\'s sharp', async () => {
    for (const [version, own] of [['2.50.4', false], ['2.52.6', false], ['2.54.2', false], ['2.54.3', true], ['2.55.1', true], ['2.56.0', true], ['3.0.0', true]] as const) {
      vi.resetModules();
      const { cursorCss } = await start('Linux x86_64', version);
      await settled();
      expect(cursorCss('move') !== 'move', version).toBe(own);
      expect(variable('default') !== 'default', version).toBe(own);
    }
  });

  it('they stand in too when the version is not told; hidden pointers and the rotation arrow stay as they are', async () => {
    const { cursorCss, eyedropper } = await start('Linux x86_64');
    await settled();
    for (const name of ['default', 'copy', 'progress', 'crosshair', 'move', 'ew-resize', 'ns-resize', 'nwse-resize', 'nesw-resize', 'text', 'grab', 'grabbing', 'pointer']) {
      expect(cursorCss(name)).toBe(name);
      expect(variable(name)).toBe(name);
    }
    expect(cursorCss(eyedropper)).toBe('crosshair');
    expect(cursorCss('none')).toBe('none');
    expect(cursorCss('rotate')).toMatch(/^url\(.*\) 12 12, crosshair$/);
  });

  it('PhotoPane\'s come back when the window moves to a screen at 100%, and go again on a scaled one', async () => {
    const { cursorCss, onCursorsChange } = await start('Linux x86_64', '2.52.6');
    const seen: string[] = [];
    onCursorsChange(() => { seen.push(cursorCss('grab').slice(0, 4)); });
    scaled.matches = false; scaled.tell!();
    expect(variable('grab')).toMatch(/^url\(/);
    scaled.matches = true; scaled.tell!();
    expect(variable('grab')).toBe('grab');
    expect(seen).toEqual(['url(', 'grab']);
  });
});

describe('in the macOS app', () => {
  it('a pointer is given with its picture of twice the size once that is drawn, everything told of it once', async () => {
    const { cursorCss, onCursorsChange } = await start('MacIntel');
    const told = vi.fn();
    onCursorsChange(told);
    const plain = cursorCss('grab');
    expect(plain).toMatch(/^url\("data:image\/svg/);
    await settled();
    expect(cursorCss('grab')).toBe(`-webkit-image-set(${plain.replace(/ 12 12, grab$/, '')} 1x, url("data:image/png;base64,48x48") 2x) 12 12, grab`);
    expect(variable('grab')).toBe(cursorCss('grab'));
    expect(told).toHaveBeenCalledTimes(1);
    expect(cursorCss('none')).toBe('none');
  });

  it('the pointers stay as they are where the picture cannot be drawn', async () => {
    draws = false;
    const { cursorCss } = await start('MacIntel');
    await settled();
    expect(cursorCss('move')).toMatch(/^url\("data:image\/svg.*\) 12 12, move$/);
    expect(variable('move')).toBe(cursorCss('move'));
  });
});

it('the web version (on a Mac too) and the Windows app keep the pointers as they are', async () => {
  for (const platform of [null, 'Win32']) {
    vi.resetModules();
    const { cursorCss } = await start(platform);
    await settled();
    expect(cursorCss('move')).toMatch(/^url\("data:image\/svg[^)]*"\) 12 12, move$/);
    expect(variable('default')).toBe(cursorCss('default'));
  }
});
