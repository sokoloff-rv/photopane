// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { fmtOf, hasLayers, isOwnFile, keptInPsd, baseName, ownExtension, saveBaseName, sameFile, savesInPlace, tiedTo, typedBaseName } from '../../src/io/saverules';
import { Layer, newRasterLayer, defaultEffect } from '../../src/core/layer';

const doc = (...layers: Layer[]) => ({ layers });
const plain = () => newRasterLayer('Background', 4, 4);

describe('the format a file name is written in', () => {
  it.each([
    ['photo.jpg', 'jpeg'], ['photo.JPEG', 'jpeg'], ['photo.jpe', 'jpeg'], ['photo.jfif', 'jpeg'],
    ['a.b.png', 'png'], ['x.WebP', 'webp'], ['page.pdf', 'pdf'], ['art.PSD', 'psd'],
  ])('%s → %s', (name, fmt) => expect(fmtOf(name)).toBe(fmt));

  it.each(['anim.gif', 'old.bmp', 'new.avif', 'scan.tiff', 'noextension', 'jpg', 'photo.jpg.bak'])('%s is not written in its own format', name => {
    expect(fmtOf(name)).toBeNull();
  });

  it('drops only the last extension from a name', () => {
    expect(baseName('a.b.png')).toBe('a.b');
    expect(baseName('noextension')).toBe('noextension');
  });
});

describe('the name the save window offers', () => {
  it('is the file\'s name without its extension', () => {
    expect(saveBaseName({ fileName: 'Poster.v2.psd', name: 'Poster.v2' })).toBe('Poster.v2');
    expect(saveBaseName({ fileName: 'photo.JPG', name: 'photo' })).toBe('photo');
  });
  it('with no file (a new picture, a copy), is the document\'s name as it is, a dot in it no extension', () => {
    expect(saveBaseName({ fileName: null, name: 'Poster.v2 (copy)' })).toBe('Poster.v2 (copy)');
    expect(saveBaseName({ fileName: null, name: 'logo.final' })).toBe('logo.final');
    expect(saveBaseName({ fileName: null, name: 'Untitled' })).toBe('Untitled');
  });
});

describe('the extension of the document\'s own file, for the tab', () => {
  it.each([
    ['art.psd', '.psd'], ['IMG_0001.JPG', '.JPG'], ['photo.jpeg', '.jpeg'], ['a.b.png', '.png'], ['x.webp', '.webp'], ['page.pdf', '.pdf'],
  ])('of %s is %s, as the name has it', (fileName, ext) => {
    expect(ownExtension({ fileHandle: {}, fileName })).toBe(ext);
  });
  it.each<[string, Parameters<typeof ownExtension>[0]]>([
    ['a new picture', { fileHandle: null, fileName: null }],
    ['a file the browser gave no access to, or a download', { fileHandle: null, fileName: 'photo.png' }],
    ['a GIF', { fileHandle: {}, fileName: 'anim.gif' }], ['a BMP', { fileHandle: {}, fileName: 'old.bmp' }], ['an AVIF', { fileHandle: {}, fileName: 'new.avif' }],
  ])('there is none for %s', (_what, d) => {
    expect(ownExtension(d)).toBe('');
  });
});

describe('a document kept in a PSD', () => {
  it('has a PSD for its file, in any spelling (one downloaded, or opened without access to its file, too)', () => {
    for (const fileName of ['art.psd', 'ART.PSD', 'a.b.psd']) expect(keptInPsd({ fileName })).toBe(true);
  });
  it('is not a new picture, a copy, or one kept in another format', () => {
    for (const fileName of [null, '', 'photo.jpg', 'photo.psd.jpg', 'psd', 'anim.gif']) expect(keptInPsd({ fileName })).toBe(false);
  });
});

describe('whether Ctrl+S writes into the document\'s file with no save window', () => {
  const psd = { fileHandle: {}, fileName: 'art.psd', psdLosses: [] as string[] };
  it('it does with a file of a format that is written', () => {
    expect(savesInPlace(psd)).toBe(true);
    expect(savesInPlace({ ...psd, fileName: 'photo.JPG' })).toBe(true);
  });
  it('not without a file to write into, for another format, or over a PSD with what is not kept', () => {
    expect(savesInPlace({ ...psd, fileHandle: null })).toBe(false);
    expect(savesInPlace({ ...psd, fileName: null })).toBe(false);
    expect(savesInPlace({ ...psd, fileName: 'anim.gif' })).toBe(false);
    expect(savesInPlace({ ...psd, psdLosses: ['alpha'] })).toBe(false);
  });
});

describe('a name typed in the save window', () => {
  const none = { fileHandle: null, fileName: null };
  it.each<[string, Parameters<typeof typedBaseName>[2], string]>([
    ['photo.psd', 'psd', 'photo'], ['photo.PSD', 'psd', 'photo'], ['photo.jpg', 'jpeg', 'photo'], ['photo.jpeg', 'jpeg', 'photo'], ['a.b.png', 'png', 'a.b'],
    ['.psd', 'psd', ''],
  ])('%s for %s is %s: the format\'s own extension is not doubled', (typed, fmt, base) => expect(typedBaseName(none, typed, fmt)).toBe(base));
  it.each<[string, Parameters<typeof typedBaseName>[2]]>([['photo', 'psd'], ['photo.jpg', 'psd'], ['photo.psd', 'jpeg'], ['Poster.v2', 'png']])('%s for %s stays whole', (typed, fmt) => {
    expect(typedBaseName(none, typed, fmt)).toBe(typed);
  });
  it('a file named with the extension twice keeps its name', () => {
    expect(typedBaseName({ fileHandle: {}, fileName: 'photo.psd.psd' }, 'photo.psd', 'psd')).toBe('photo.psd');
    expect(typedBaseName({ fileHandle: {}, fileName: 'photo.psd' }, 'photo.psd', 'psd')).toBe('photo');
  });
});

describe('layers a flat file would lose', () => {
  it('one plain visible pixel layer loses nothing', () => {
    expect(hasLayers(doc(plain()))).toBe(false);
  });

  it('two layers, or a group, would be flattened', () => {
    expect(hasLayers(doc(plain(), plain()))).toBe(true);
    const g = new Layer('group', 'Group');
    expect(hasLayers(doc(g, plain()))).toBe(true);
    expect(hasLayers(doc())).toBe(true);
  });

  it.each<[string, (l: Layer) => void]>([
    ['a type layer', l => { l.kind = 'text'; }],
    ['a hidden layer', l => { l.visible = false; }],
    ['a mask', l => { l.addMask(4, 4, 0); }],
    ['a blend mode', l => { l.blend = 'multiply'; }],
    ['a lowered opacity', l => { l.opacity = 0.5; }],
    ['a lowered fill opacity', l => { l.fillOpacity = 0.5; }],
    ['a layer style', l => { l.effects.stroke[0].enabled = true; }],
    ['a layer style hidden with its eye', l => { l.effects.dropShadow[0]._hidden = true; }],
    ['a second effect of a kind', l => { l.effects.stroke.push({ ...defaultEffect('stroke'), enabled: true }); }],
  ])('%s is lost when flattened', (_what, change) => {
    const l = plain();
    change(l);
    expect(hasLayers(doc(l))).toBe(true);
  });

  it('effects that are merely listed, turned off, are no layer style', () => {
    const l = plain();
    l.effects.stroke[0].size = 20;
    l.effects.outerGlow.opacity = 1;
    expect(hasLayers(doc(l))).toBe(false);
  });
});

describe('a name in the save window that is the picture\'s own file', () => {
  const own = { fileHandle: {}, fileName: 'photo.JPG' };
  it('is the same name in the same format, whatever the spelling of the extension', () => {
    expect(isOwnFile(own, 'jpeg', 'photo.jpg')).toBe(true);
    expect(isOwnFile({ fileHandle: {}, fileName: 'art.psd' }, 'psd', 'art.psd')).toBe(true);
  });
  it('is not another name, another format, or a picture without a file', () => {
    expect(isOwnFile(own, 'jpeg', 'photo copy.jpg')).toBe(false);
    expect(isOwnFile(own, 'png', 'photo.png')).toBe(false);
    expect(isOwnFile(own, 'psd', 'photo.psd')).toBe(false);
    expect(isOwnFile({ fileHandle: null, fileName: 'photo.jpg' }, 'jpeg', 'photo.jpg')).toBe(false);
    expect(isOwnFile({ fileHandle: {}, fileName: null }, 'jpeg', 'photo.jpg')).toBe(false);
    expect(isOwnFile({ fileHandle: {}, fileName: 'anim.gif' }, 'png', 'anim.png')).toBe(false);
  });
});

describe('whether two files written to are one', () => {
  it('is one handle, or one path in the desktop app (a Windows path in any case, with either slash)', async () => {
    const h = { name: 'a.png' };
    expect(await sameFile(h, h)).toBe(true);
    expect(await sameFile({ tauriPath: '/home/me/a.png', name: 'a.png' }, { tauriPath: '/home/me/a.png', name: 'a.png' })).toBe(true);
    expect(await sameFile({ tauriPath: '/home/me/a.png' }, { tauriPath: '/home/me/A.png' })).toBe(false);
    expect(await sameFile({ tauriPath: 'C:\\Photos\\a.png' }, { tauriPath: 'c:/photos/A.PNG' })).toBe(true);
    expect(await sameFile({ tauriPath: 'C:\\Photos\\a.png' }, { tauriPath: 'C:\\Photos\\b.png' })).toBe(false);
  });

  it('is one path written with "." and ".." in it, or a doubled slash (a file opened as C:\\work\\.\\Shot.psd)', async () => {
    expect(await sameFile({ tauriPath: 'C:\\work\\.\\Shot.psd' }, { tauriPath: 'C:\\work\\Shot.psd' })).toBe(true);
    expect(await sameFile({ tauriPath: 'C:\\work\\old\\..\\Shot.psd' }, { tauriPath: 'c:/WORK/shot.psd' })).toBe(true);
    expect(await sameFile({ tauriPath: 'C:\\work\\\\Shot.psd' }, { tauriPath: 'C:\\work\\Shot.psd' })).toBe(true);
    expect(await sameFile({ tauriPath: '\\\\server\\share\\.\\a.png' }, { tauriPath: '\\\\server\\share\\a.png' })).toBe(true);
    expect(await sameFile({ tauriPath: '/home/me/./x/../a.png' }, { tauriPath: '/home/me/a.png' })).toBe(true);
    // (".." never climbs above the drive or the share)
    expect(await sameFile({ tauriPath: 'C:\\..\\a.png' }, { tauriPath: 'C:\\a.png' })).toBe(true);
    expect(await sameFile({ tauriPath: '\\\\server\\share\\..\\a.png' }, { tauriPath: '\\\\server\\a.png' })).toBe(false);
    // (other files stay other files)
    expect(await sameFile({ tauriPath: 'C:\\work\\x\\..\\Shot.psd' }, { tauriPath: 'C:\\work\\x\\Shot.psd' })).toBe(false);
    expect(await sameFile({ tauriPath: '/home/me/../a.png' }, { tauriPath: '/home/me/a.png' })).toBe(false);
  });

  it('on a Mac is one path in any case (its disks tell no case apart), a letter with its accent apart too; elsewhere not', async () => {
    const shot = { tauriPath: '/Users/me/Shots/Shot.png' }, lower = { tauriPath: '/users/me/shots/shot.png' };
    expect(await sameFile(shot, lower, true)).toBe(true);
    expect(await sameFile({ tauriPath: '/Users/me/Shots/./Old/../SHOT.PNG' }, lower, true)).toBe(true);
    // («й» as one character, and as «и» with its mark apart)
    expect(await sameFile({ tauriPath: '/Users/me/\u0419.png' }, { tauriPath: '/Users/me/\u0438\u0306.png' }, true)).toBe(true);
    expect(await sameFile(shot, { tauriPath: '/Users/me/Shots/Shot2.png' }, true)).toBe(false);
    // (Linux tells case apart)
    expect(await sameFile(shot, lower, false)).toBe(false);
  });

  it('by default follows the system it runs on: case does not count on a Mac, it does elsewhere', async () => {
    const shot = { tauriPath: '/Users/me/Shot.png' }, lower = { tauriPath: '/Users/me/shot.png' };
    const onSystem = async (platform: string) => {
      vi.resetModules();
      const spy = vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
      try { return (await import('../../src/io/saverules')).sameFile(shot, lower); }
      finally { spy.mockRestore(); }
    };
    expect(await onSystem('MacIntel')).toBe(true);
    expect(await onSystem('Linux x86_64')).toBe(false);
  });

  it('asks a browser\'s handles whether they are of one file (the same file opened twice)', async () => {
    const handle = (path: string) => ({ path, isSameEntry: async (o: any) => o?.path === path });
    expect(await sameFile(handle('x'), handle('x'))).toBe(true);
    expect(await sameFile(handle('x'), handle('y'))).toBe(false);
    // (a handle that cannot tell, or refuses to: not the same)
    expect(await sameFile({ name: 'a.png' }, { name: 'a.png' })).toBe(false);
    expect(await sameFile({ isSameEntry: async () => { throw new Error('gone'); } }, {})).toBe(false);
  });

  it('is never a download, nothing, or a path against a handle', async () => {
    expect(await sameFile('download', 'download')).toBe(false);
    expect(await sameFile(null, null)).toBe(false);
    expect(await sameFile({ tauriPath: 'C:\\a.png' }, { name: 'a.png', isSameEntry: async () => true })).toBe(false);
  });
});

describe('the documents tied to a file', () => {
  const doc = (fileHandle: any) => ({ fileHandle });
  const handle = (path: string) => ({ path, isSameEntry: async (o: any) => o?.path === path });

  it('are those of this very file, however its path is written, not of one named alike in another folder', async () => {
    const a = doc({ tauriPath: 'C:\\Pics\\Photo.psd', name: 'Photo.psd' }), b = doc({ tauriPath: 'C:\\Pics\\old\\Photo.psd', name: 'Photo.psd' }), fresh = doc(null);
    expect(await tiedTo({ tauriPath: 'c:/pics/PHOTO.PSD' }, [fresh, b, a])).toEqual([a]);
    expect(await tiedTo({ tauriPath: 'C:\\Pics\\new\\Photo.psd' }, [fresh, a, b])).toEqual([]);
    const c = doc(handle('x')), d = doc(handle('y'));
    expect(await tiedTo(handle('y'), [c, d, a])).toEqual([d]);
  });

  it('leave out the one named, and are none for a file nothing is known of (a browser without handles, a download)', async () => {
    const a = doc(handle('x')), b = doc(null);
    expect(await tiedTo(handle('x'), [a, b], a)).toEqual([]);
    expect(await tiedTo(handle('x'), [a, b], b)).toEqual([a]);
    for (const none of [undefined, null, 'download']) expect(await tiedTo(none, [a, b, doc('download')])).toEqual([]);
  });
});

describe('the picture\'s own file picked in the system\'s save window (its metadata kept)', () => {
  const onSystem = async <T>(platform: string, run: (m: typeof import('../../src/io/saverules')) => Promise<T>) => {
    vi.resetModules();
    const spy = vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
    try { return await run(await import('../../src/io/saverules')); }
    finally { spy.mockRestore(); }
  };
  const onMac = <T>(run: (m: typeof import('../../src/io/saverules')) => Promise<T>) => onSystem('MacIntel', run);
  const own = { tauriPath: '/Users/me/Pics/Portrait.jpg', name: 'Portrait.jpg' };

  it('on a Mac, a name differing only in case is another file (a disk telling case apart), not the own one', async () => {
    const picked = { tauriPath: '/Users/me/Pics/portrait.jpg', name: 'portrait.jpg' };
    expect(await onMac(m => m.pickedOwnFile(picked, own))).toBe(false);
    // (to be opened, or saved over from another tab, it is the same one in any case there)
    expect(await onMac(m => m.sameFile(picked, own))).toBe(true);
  });

  it('on a Mac, the own name with a letter written with its accent apart (or not) is the own file; elsewhere not', async () => {
    // («é» as one character in the file opened, as «e» and its accent in the file picked, and the other way round)
    const nfc = { tauriPath: '/Users/me/Pics/Caf\u00e9.jpg' }, nfd = { tauriPath: '/Users/me/Pics/Cafe\u0301.jpg' };
    expect(await onMac(m => m.pickedOwnFile(nfd, nfc))).toBe(true);
    expect(await onMac(m => m.pickedOwnFile(nfc, nfd))).toBe(true);
    expect(await onMac(m => m.pickedOwnFile({ tauriPath: '/Users/me/Pics/./Old/../Cafe\u0301.jpg' }, nfc))).toBe(true);
    // (in another case, still another file)
    expect(await onMac(m => m.pickedOwnFile({ tauriPath: '/Users/me/Pics/cafe\u0301.jpg' }, nfc))).toBe(false);
    // (Linux tells the two forms apart: two files)
    expect(await onSystem('Linux x86_64', m => m.pickedOwnFile(nfd, nfc))).toBe(false);
  });

  it('is the own file under its own path, the same handle, or a Windows path in any case', async () => {
    expect(await onMac(m => m.pickedOwnFile({ tauriPath: '/Users/me/Pics/./Portrait.jpg' }, own))).toBe(true);
    expect(await onMac(m => m.pickedOwnFile(own, own))).toBe(true);
    expect(await onMac(m => m.pickedOwnFile({ tauriPath: 'C:\\Pics\\portrait.JPG' }, { tauriPath: 'c:/pics/Portrait.jpg' }))).toBe(true);
    expect(await onMac(m => m.pickedOwnFile({ tauriPath: '/Users/me/Pics/Other.jpg' }, own))).toBe(false);
    expect(await onMac(m => m.pickedOwnFile('download', own))).toBe(false);
  });
});
