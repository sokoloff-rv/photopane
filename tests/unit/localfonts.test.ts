import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Access to the computer's fonts (core/fonts.ts) where PhotoPane runs: the web version, the Windows app (WebView2,
 * where PhotoPane gives the access itself through allow_local_fonts, main.rs) and the macOS and Linux apps (their web
 * views have no Local Font Access API). The page's surroundings are stood in for: the user agent, the app's bridge,
 * the API and the permission kept for it. What is called, in order, goes to `calls`.
 */

const AGENT = {
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
};
const FACE = { postscriptName: 'Qzx-Regular', fullName: 'Qzx Regular', family: 'Qzx', style: 'Regular', blob: async () => new Blob([]) };

let calls: string[];
let permission: PermissionState;

/** `app`: the desktop app on this system (none: the web version); `api`: the web view has queryLocalFonts. */
function runIn(o: { app?: 'windows' | 'mac'; api: boolean; permission: PermissionState; invokeFails?: boolean }) {
  permission = o.permission;
  const page: Record<string, unknown> = {};
  if (o.app) {
    page.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string) => {
        calls.push(cmd);
        if (o.invokeFails) throw new Error('no WebView2 profile');
        if (cmd === 'allow_local_fonts') permission = 'granted';
      },
    };
  }
  if (o.api) page.queryLocalFonts = async () => { calls.push(`query:${permission}`); return [FACE]; };
  vi.stubGlobal('window', page);
  vi.stubGlobal('navigator', {
    userAgent: o.app ? AGENT[o.app] : AGENT.windows,
    permissions: { query: async (d: PermissionDescriptor) => ({ state: d.name === ('local-fonts' as PermissionName) ? permission : 'prompt' }) },
  });
}

beforeEach(() => {
  vi.resetModules();
  calls = [];
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the permission PhotoPane finds', () => {
  it('in the Windows app a refusal is one more question: only the web view\'s own window of 0.9.0 could have given it', async () => {
    const fonts = await import('../../src/core/fonts');
    runIn({ app: 'windows', api: true, permission: 'denied' });
    expect(await fonts.localFontsPermission()).toBe('prompt');
    for (const p of ['prompt', 'granted'] as const) {
      runIn({ app: 'windows', api: true, permission: p });
      expect(await fonts.localFontsPermission()).toBe(p);
    }
  });

  it('in the web version a refusal of the browser stays one; the macOS and Linux apps have no such API', async () => {
    const fonts = await import('../../src/core/fonts');
    runIn({ api: true, permission: 'denied' });
    expect(await fonts.localFontsPermission()).toBe('denied');
    runIn({ app: 'mac', api: false, permission: 'prompt' });
    expect(await fonts.localFontsPermission()).toBe('unsupported');
    expect(fonts.inDesktopApp()).toBe(true);
  });
});

describe('reading the list of the computer\'s fonts', () => {
  it('the Windows app gives the access first, so the web view has nothing to ask', async () => {
    runIn({ app: 'windows', api: true, permission: 'prompt' });
    const fonts = await import('../../src/core/fonts');
    expect(await fonts.loadLocalFontList()).toEqual([FACE]);
    expect(calls).toEqual(['allow_local_fonts', 'query:granted']);
    // (read once: the list is kept)
    expect(await fonts.loadLocalFontList()).toEqual([FACE]);
    expect(calls).toHaveLength(2);
  });

  it('should the app fail to give it, the fonts are still read: the web view asks in its own window, as before', async () => {
    runIn({ app: 'windows', api: true, permission: 'prompt', invokeFails: true });
    const fonts = await import('../../src/core/fonts');
    expect(await fonts.loadLocalFontList()).toEqual([FACE]);
    expect(calls).toEqual(['allow_local_fonts', 'query:prompt']);
  });

  it('the web version and the macOS app send nothing to an app', async () => {
    runIn({ api: true, permission: 'prompt' });
    let fonts = await import('../../src/core/fonts');
    expect(await fonts.loadLocalFontList()).toEqual([FACE]);
    expect(calls).toEqual(['query:prompt']);

    vi.resetModules();
    calls = [];
    runIn({ app: 'mac', api: false, permission: 'prompt' });
    fonts = await import('../../src/core/fonts');
    expect(await fonts.loadLocalFontList()).toBeNull();
    expect(calls).toEqual([]);
  });
});
