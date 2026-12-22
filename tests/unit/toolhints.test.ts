// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createTools } from '../../src/tools/index';
import { BlurGalleryTool } from '../../src/tools/blurgallery';
import { TransformTool } from '../../src/tools/transform';
import { SplitCompareTool } from '../../src/tools/splitcompare';
import { GUIDE } from '../../src/ui/guidetext';
import { t, setLang, type Lang } from '../../src/i18n';

// (the hints ask the app for the picture's selection and History, the layers chosen, and «Keep proportions»)
const app: any = vi.hoisted(() => ({ doc: null, tool: null, settings: {}, layersPanel: { selected: () => app.chosen }, chosen: [] }));
vi.mock('../../src/app', () => ({ app }));

/**
 * The status bar's hints (Tool.hintKey, ui/statusbar.ts): each kind of a tool (the three lassos, a rectangle or an
 * ellipse…) and each thing under way (an outline begun, a text being edited, no crop frame) has a hint of its own. What
 * is under way is set here by hand; the browser tests (tests/e2e/status-hints.spec.ts) get there with the mouse.
 */
const both = (key: string): [string, string] => (['ru', 'en'] as Lang[]).map(l => { setLang(l); return t(key); }) as [string, string];
const frame = { x: 0, y: 0, w: 10, h: 10 };

/** Every state of a tool that has a hint of its own: how the tool gets there from a new one, with no picture open. */
const STATES: Record<string, Record<string, (tl: any) => void>> = {
  move: {
    'Auto-Select on': tl => { tl.o.autoSelect = true; }, 'Auto-Select off': tl => { tl.o.autoSelect = false; },
    'with a selection': () => { app.doc = { selection: {} }; app.chosen = [{ kind: 'raster' }]; },
  },
  marquee: {
    rectangle: tl => { tl.o.shape = 'rect'; }, 'rectangle, with a selection': tl => { tl.o.shape = 'rect'; app.doc = { selection: {} }; },
    ellipse: tl => { tl.o.shape = 'ellipse'; }, 'ellipse, with a selection': tl => { tl.o.shape = 'ellipse'; app.doc = { selection: {} }; },
  },
  lasso: {
    freehand: tl => { tl.o.type = 'free'; },
    polygonal: tl => { tl.o.type = 'poly'; }, 'polygonal, begun': tl => { tl.o.type = 'poly'; tl.pts = [frame]; },
    magnetic: tl => { tl.o.type = 'magnetic'; }, 'magnetic, begun': tl => { tl.o.type = 'magnetic'; tl.pts = [frame]; },
    'just closed': tl => {
      const entry = {}, sel = {};
      app.doc = { selection: sel, history: { entries: [entry], index: 0 } };
      app.tool = tl;
      tl.o.type = 'poly'; tl.closed = { doc: app.doc, entry, sel, committed: false, type: 'poly' };
    },
  },
  crop: { 'with a frame': tl => { tl.rect = frame; }, 'with no frame': tl => { tl.rect = null; } },
  perspCrop: { 'with a frame': tl => { tl.quad = [frame, frame, frame, frame]; }, 'with no frame': tl => { tl.quad = null; } },
  stamp: { 'no source yet': tl => { tl.source = null; }, 'source chosen': tl => { tl.source = frame; } },
  gradient: { linear: tl => { tl.o.type = 'linear'; }, radial: tl => { tl.o.type = 'radial'; } },
  text: { 'nothing edited': tl => { tl.editing = null; }, 'a text edited': tl => { tl.editing = {}; } },
  shape: Object.fromEntries(['rect', 'ellipse', 'triangle', 'line'].map(k => [k, (tl: any) => { tl.o.kind = k; }])),
  // (not on the toolbar: Free Transform, the three blurs with handles, and the line of Before / after)
  transform: {
    scale: tl => { tl.mode = 'free'; }, 'scale, Keep proportions': tl => { tl.mode = 'free'; app.settings.transformKeepRatio = true; },
    distort: tl => { tl.mode = 'distort'; }, perspective: tl => { tl.mode = 'perspective'; },
  },
  blurGallery: Object.fromEntries(['field', 'iris', 'tilt'].map(m => [m, (tl: any) => { tl.mode = m; }])),
};
const newTools = () => [...createTools(), new TransformTool(), new BlurGalleryTool(), new SplitCompareTool()];

/** [the state, its hint's key] for every tool. */
function hints(): [string, string][] {
  const ids = newTools().map(tl => tl.id);
  expect(Object.keys(STATES).filter(id => !ids.includes(id)), 'states of no tool').toEqual([]);
  return ids.flatMap(id => Object.entries(STATES[id] ?? { '': () => {} }).map(([state, set]): [string, string] => {
    Object.assign(app, { doc: null, tool: null, settings: {}, chosen: [] });
    const tl = newTools().find(x => x.id === id)!;
    set(tl);
    return [state ? `${id}: ${state}` : id, tl.hintKey];
  }));
}

describe('the hints of the status bar', () => {
  it('every kind and state of every tool has one, in both languages, told from all the others', () => {
    const all = hints();
    for (const L of [0, 1] as const) {
      const seen = new Map<string, string>();
      for (const [state, key] of all) {
        const text = both(key)[L];
        expect(text, `${state} (${key})`).not.toBe(key);
        expect(text.length, state).toBeGreaterThan(40);
        expect(seen.get(text), `${state} says the same as another one`).toBeUndefined();
        seen.set(text, state);
      }
    }
  });

  it('no hint is left that no tool shows', () => {
    const keys = [...readFileSync('src/i18n.ts', 'utf8').matchAll(/^ {2}'(hint\.[^']+)':/gm)].map(m => m[1]);
    expect(hints().map(h => h[1]).sort()).toEqual([...keys].sort());
  });

  it('one line of whole sentences: no longer than fits beside the picture\'s size and profile, none of them a list of keys', () => {
    for (const [state, key] of hints()) for (const text of both(key)) {
      expect(text.length, `${state}: ${text}`).toBeLessThanOrEqual(160);
      // (a key and what it does, joined by a dash or a colon instead of a verb: «Alt — от центра», "Shift: free")
      expect(text, state).not.toMatch(/(Ctrl|Alt|Shift|Enter|Esc)\s*(—|:)/);
      expect(text, state).not.toMatch(/щ[её]лк|!/i);
      expect(text.endsWith('.'), `${state}: no full stop at the end`).toBe(false);
    }
  });

  it('Move with a selection: a piece moves, of the mask edited too, but type whole', () => {
    const [raster, text] = [{ kind: 'raster' }, { kind: 'text' }], group = (...children: any[]) => ({ kind: 'group', isGroup: true, children });
    for (const [autoSelect, whole] of [[true, 'hint.move'], [false, 'hint.move.selected']] as const) {
      /** the hint with these layers chosen in the panel, and this one under the pointer */
      const key = (chosen: any[], under: any = null, maskEdited: any = null) => {
        const tl: any = newTools().find(x => x.id === 'move')!;
        tl.o.autoSelect = autoSelect; tl.hoverLayer = under;
        app.doc = { selection: {}, maskEdited }; app.chosen = chosen;
        return tl.hintKey;
      };
      expect(key([raster])).toBe('hint.move.piece');
      expect(key([group(text, group(raster))]), 'a group with a picture in it').toBe('hint.move.piece');
      expect(key([text, raster]), 'several').toBe('hint.move.piece');
      expect(key([text]), 'type').toBe(whole);
      expect(key([group(text)]), 'a group of type').toBe(whole);
      expect(key([text], null, {}), 'the mask of a type layer').toBe('hint.move.piece');
      // the layer under the pointer is the one a drag takes, unless it is among those chosen
      expect(key([raster], text), 'type under the pointer').toBe(whole);
      expect(key([text], raster)).toBe('hint.move.piece');
      expect(key([text], raster, {}), 'the mask is left for the other layer').toBe('hint.move.piece');
      expect(key([raster, text], text), 'type chosen with a picture').toBe('hint.move.piece');
    }
    app.chosen = [];
  });

  it('a marquee adding to the selection, or subtracting from it, is not said to replace it', () => {
    app.doc = { selection: {} };
    for (const mode of ['add', 'subtract', 'intersect']) {
      const tl: any = newTools().find(x => x.id === 'marquee')!;
      tl.o.mode = mode;
      expect(tl.hintKey, mode).toBe('hint.marquee.rect');
    }
  });

  it('what the lassos say is what each of them does', () => {
    const [free, poly, polyOpen, magnetic] = ['free', 'poly', 'poly.open', 'magnetic'].map(k => both('hint.lasso.' + k));
    expect(free[0]).toContain('не отпуская кнопку мыши'); expect(free[1]).toContain('with the mouse button held');
    expect(poly[0]).toContain('прямые линии'); expect(poly[1]).toContain('straight lines');
    expect(polyOpen[0]).toContain('нажмите Enter или кликните по первой точке'); expect(polyOpen[1]).toContain('press Enter or click its first point');
    expect(magnetic[0]).toContain('не нажимая кнопку'); expect(magnetic[1]).toContain('without holding the button');
  });

  it('a line held by Shift is said the same way everywhere: the hints and Learn', () => {
    const learn = (title: string) => GUIDE.flatMap(s => s.items).find(i => i.t[1] === title)!.d;
    for (const [ru, en] of [both('hint.shape.line'), both('hint.gradient.linear'), both('hint.lasso.poly'), learn('Shape'), learn('Gradient'), learn('Lasso')]) {
      expect(ru).toMatch(/С Shift|с Shift/);
      expect(ru).toContain('идёт строго по горизонтали, вертикали или диагонали');
      expect(en).toContain('horizontal, vertical, or diagonal');
    }
  });

  it('a line is not said to grow from its centre, as the other shapes do with Alt', () => {
    for (const kind of ['rect', 'ellipse', 'triangle']) for (const text of both('hint.shape.' + kind)) expect(text, kind).toContain('Alt');
    for (const text of both('hint.shape.line')) expect(text).not.toContain('Alt');
  });
});

describe('Help → Learn', () => {
  it('keeps to «кликните», says nothing is easy, and has no exclamation marks', () => {
    const texts = GUIDE.flatMap(s => [...(s.intro ? [s.intro] : []), ...s.items.map(i => i.d)]);
    for (const [ru, en] of texts) {
      expect(ru).not.toMatch(/щ[её]лк|легко|!/i);
      expect(en).not.toMatch(/\beasily\b|\beasy\b|!/i);
    }
  });

  it('is told in short paragraphs, both languages paragraph by paragraph', () => {
    // (the AI items are written with the cloud services and go by their own measure)
    for (const s of GUIDE.filter(s => s.id !== 'ai')) for (const it of s.items) {
      const [ru, en] = it.d.map(d => d.split('\n\n'));
      expect(en.length, it.t[1]).toBe(ru.length);
      for (const p of [...ru, ...en]) expect(p.length, `${it.t[1]}: ${p.slice(0, 40)}…`).toBeLessThanOrEqual(900);
    }
  });
});
