/**
 * Makes src/data/gfontpreviews.ts: the name of every Google Fonts family of the catalogue (src/data/gfonts.ts) drawn
 * in that family, as the outline of the letters (one SVG path per name). The font menu shows these pictures, so that
 * opening it asks the network for nothing; the fonts themselves are downloaded only when the user picks one. A drawn
 * name is artwork made with the font, not a font file: no font software is put into the app by this.
 *
 * The catalogue is the list in src/data/gfonts.ts as it stands when the script runs (228 families when the output
 * was last made, on 2026-12-11); the fonts are the versions Google Fonts serves on that day.
 *
 * It runs on the developer's machine only, when the catalogue changes; the app and the tests never run it. It
 * downloads from Google Fonts (fonts.googleapis.com, fonts.gstatic.com) a small font with just the letters of each
 * name, weight 400 or the nearest the family has, and keeps the files in a folder of the system's temporary files, so
 * a second run downloads nothing.
 *
 * Needs Node 20 or newer and opentype.js (1.3.x), which is not a dependency of the app. It is looked for from the
 * folder the script is started in, so either
 *     npm install --no-save opentype.js@1.3.4        (in the project; package.json is not changed)
 *     node scripts/gfont-previews.mjs
 * or, with opentype.js installed in any other folder, start it from that folder:
 *     node <project>/scripts/gfont-previews.mjs
 *
 * How the data is kept small. A name is one path of whole numbers at 100 units per em. A few dozen families draw
 * their letters as a texture of dots, lines or scratches (most of the Rubik display families), thousands of contours
 * to a name: a name whose path is over the limit (8000 characters) is made again at 64 units per em, and if it is
 * still over the limit, it is straightened: its curves become straight segments, points that stand less than a
 * tolerance off the line between their neighbours go (Douglas–Peucker), and the smallest contours are dropped. The
 * mildest of a row of steps that brings the path within the limit is taken (from half a unit and nothing dropped, to
 * 2.5 units and contours under 64 square units dropped). At the menu's size this loses nothing one can see; the
 * textured names come out a little more solid. A family named in --keep is left as it is, whatever its size: Rubik
 * 80s Fade is nothing but dots, and no step keeps it readable.
 *
 * Options: --em <list>     units per em of the outlines, the finest first (default 100,64);
 *          --limit <n>     characters a path may have before the next coarser precision, then the straightening,
 *                          is tried (default 8000);
 *          --keep <names>  families never straightened, separated by commas (default "Rubik 80s Fade");
 *          --speck <n>     a contour smaller than this part of the em is drawn as a square (default 0.05);
 *          --check         write nothing, only say what would change.
 * The output says when it was made and from how many families; tests/unit/gfontpreviews.test.ts fails when the
 * catalogue and the previews do not match, which is the sign to run this again.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
/** Units per em of the outlines, from the finest: a family takes the first that keeps its name within LIMIT. */
const EMS = (arg('--em') ?? '100,64').split(',').map(Number);
/** Characters of a path above which the next coarser precision is tried. */
const LIMIT = Number(arg('--limit') ?? 8000);
/** Families left with their curves and every contour, whatever the size of the path. */
const KEEP = (arg('--keep') ?? 'Rubik 80s Fade').split(',').map(n => n.trim()).filter(Boolean);
/**
 * The steps of straightening, from the mildest: [how far (units) a point may stand off the line between its
 * neighbours and go, the area (square units) under which a contour is dropped].
 */
const STEPS = [[0.5, 0], [0.75, 1], [1, 2], [1, 4], [1.25, 6], [1.5, 9], [1.5, 16], [2, 25], [2, 36], [2.5, 64]];
/** A contour smaller than this part of the em both ways (0.8 px in the menu's 16 px) is drawn as a square. */
const SPECK = Number(arg('--speck') ?? 0.05);
/** How far (units) the control point of a curve written as a smooth continuation may be from the true one. */
const SMOOTH = 1;
const CHECK = args.includes('--check');
const OUT = path.join(root, 'src/data/gfontpreviews.ts');
const STORE = path.join(os.tmpdir(), 'photopane-gfont-previews');

let opentype;
try { opentype = createRequire(path.join(process.cwd(), 'x.js'))('opentype.js'); }
catch { console.error('opentype.js is not installed here: see the top of this file.'); process.exit(1); }

/** The catalogue rows: [family, category, upright weights (bit 0 = 100 … bit 8 = 900), italic weights, weight range or 0]. */
function catalogue() {
  const src = fs.readFileSync(path.join(root, 'src/data/gfonts.ts'), 'utf8');
  const rows = [];
  for (const m of src.matchAll(/^\s*(\["[^\n]*\]),\s*$/gm)) rows.push(JSON.parse(m[1]));
  if (!rows.length) throw new Error('no families found in src/data/gfonts.ts');
  return rows;
}

/** The weight the name is drawn in: 400, or the nearest the family has (as the font menu drew its previews before). */
function previewWeight([, , weights, , range]) {
  if (range) return Math.min(Math.max(400, range[0]), range[1]);
  const list = [100, 200, 300, 400, 500, 600, 700, 800, 900].filter((_, i) => weights & (1 << i));
  return list.includes(400) ? 400 : list[0] ?? 400;
}

async function get(url, as) {
  for (let attempt = 1; ; attempt++) {
    try {
      // (no browser's name: the font service then answers with one TrueType file, which opentype.js reads)
      const r = await fetch(url, { headers: { 'user-agent': 'font-preview-generator' } });
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      return as === 'text' ? await r.text() : Buffer.from(await r.arrayBuffer());
    } catch (e) {
      if (attempt >= 4) throw e;
      await new Promise(res => setTimeout(res, 500 * attempt));
    }
  }
}

/** The small font with the letters of the family's name (kept between runs). */
async function nameFont(row) {
  const [family] = row, w = previewWeight(row);
  const file = path.join(STORE, `${family.replace(/[^A-Za-z0-9]+/g, '-')}-${w}.ttf`);
  if (fs.existsSync(file)) return fs.readFileSync(file);
  const name = encodeURIComponent(family).replace(/%20/g, '+');
  const css = await get(`https://fonts.googleapis.com/css2?family=${name}:wght@${w}&text=${encodeURIComponent(family)}`, 'text');
  const url = /url\(([^)]+)\)/.exec(css)?.[1]?.replace(/['"]/g, '');
  if (!url) throw new Error(`no font in the stylesheet of ${family}`);
  const bytes = await get(url, 'bytes');
  fs.mkdirSync(STORE, { recursive: true });
  fs.writeFileSync(file, bytes);
  return bytes;
}

/** A number of a path with as few characters as it takes after the one before it. */
const join = nums => nums.map((n, i) => (i && n >= 0 ? ' ' : '') + n).join('');

/** The outline cut into its contours (each starts with a move). */
function contours(cmds) {
  const out = [];
  for (const c of cmds) {
    if (c.type === 'M') out.push([c]);
    else if (c.type !== 'Z') out.at(-1).push(c);
  }
  return out;
}

/** The box around a contour and its area with a sign (the direction it runs in), from its points and control points. */
function measure(contour) {
  const pts = contour.flatMap(c => [...(c.x1 !== undefined ? [[c.x1, c.y1]] : []), ...(c.x2 !== undefined ? [[c.x2, c.y2]] : []), [c.x, c.y]]);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, area = 0;
  pts.forEach(([x, y], i) => {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    const [nx, ny] = pts[(i + 1) % pts.length];
    area += x * ny - nx * y;
  });
  return { x0, y0, x1, y1, area: area / 2 };
}

/**
 * The name set in the font at `em` units per em, the baseline at y = 0 (y grows downwards), as a compact SVG path:
 * whole numbers, relative commands, no closing commands (a filled outline closes by itself), a curve that goes on
 * smoothly from the one before written without its control point ("t"), and a speck smaller than `speck` units
 * (under a pixel on screen; some families are made of thousands) drawn as a square of the same area. Returns the
 * path, the advance width of the name and how far the letters reach above and below the baseline.
 */
function outline(font, text, em) {
  const speck = em * SPECK, R = Math.round;
  let d = '', last = '', cx = 0, cy = 0, top = 0, bottom = 0;
  /** area of specks not drawn yet, by the direction of the contour */
  const owed = [0, 0];
  const put = (c, nums) => {
    // (a repeated command letter is left out; after a move further pairs would read as lines, so it is always written)
    d += (c === last && c !== 'm' && c !== 'M' ? (nums[0] >= 0 ? ' ' : '') : c) + join(nums);
    last = c;
  };
  const move = (x, y) => { put(d ? 'm' : 'M', d ? [x - cx, y - cy] : [x, y]); cx = x; cy = y; };
  for (const contour of contours(font.getPath(text, 0, 0, em, { kerning: true }).commands)) {
    const box = measure(contour);
    top = Math.min(top, box.y0); bottom = Math.max(bottom, box.y1);
    if (box.x1 - box.x0 < speck && box.y1 - box.y0 < speck) {
      // (the area a square of whole units leaves out or adds goes to the next speck, so a field of dots smaller
      // than a unit keeps its tone)
      const k = box.area > 0 ? 0 : 1;
      owed[k] += Math.abs(box.area);
      const side = Math.round(Math.sqrt(owed[k]));
      if (!side) continue;
      owed[k] -= side * side;
      move(R((box.x0 + box.x1 - side) / 2), R((box.y0 + box.y1 - side) / 2));
      // (the path stands where the square is left open; the next move is counted from there)
      if (k === 0) { put('h', [side]); put('v', [side]); put('h', [-side]); cy += side; }
      else { put('v', [side]); put('h', [side]); put('v', [-side]); cx += side; }
      continue;
    }
    /** the control point of the curve before, when the last command was a curve */
    let ctrl = null;
    for (const c of contour) {
      const x = R(c.x), y = R(c.y);
      if (c.type === 'M') { move(x, y); ctrl = null; continue; }
      if (c.type === 'L') {
        if (x === cx && y === cy) continue;
        if (y === cy) put('h', [x - cx]);
        else if (x === cx) put('v', [y - cy]);
        else put('l', [x - cx, y - cy]);
        ctrl = null;
      } else if (c.type === 'Q') {
        const x1 = R(c.x1), y1 = R(c.y1);
        if (x === cx && y === cy && x1 === cx && y1 === cy) continue;
        // the control point a smooth continuation would have: the one before, mirrored in the current point
        const sx = ctrl ? 2 * cx - ctrl[0] : cx, sy = ctrl ? 2 * cy - ctrl[1] : cy;
        if (ctrl && Math.abs(sx - c.x1) <= SMOOTH && Math.abs(sy - c.y1) <= SMOOTH) { put('t', [x - cx, y - cy]); ctrl = [sx, sy]; }
        else { put('q', [x1 - cx, y1 - cy, x - cx, y - cy]); ctrl = [x1, y1]; }
      } else {
        const x1 = R(c.x1), y1 = R(c.y1), x2 = R(c.x2), y2 = R(c.y2);
        if (x === cx && y === cy && x1 === cx && y1 === cy && x2 === cx && y2 === cy) continue;
        put('c', [x1 - cx, y1 - cy, x2 - cx, y2 - cy, x - cx, y - cy]);
        ctrl = null;
      }
      cx = x; cy = y;
    }
  }
  return { d, em, width: Math.ceil(font.getAdvanceWidth(text, em, { kerning: true })), top: -top / em, bottom: bottom / em };
}

/** The contours of a path made by `outline`, as closed rows of points: every curve cut into straight pieces. */
function polygons(d) {
  const out = [];
  let x = 0, y = 0, cur = null, ctrl = null;
  /** the pieces of a curve from the current point, by how far it bends from its chord (`bend`, units) */
  const pieces = (bend, at) => {
    const n = Math.max(1, Math.ceil(Math.sqrt(bend / 0.2)));
    for (let i = 1; i <= n; i++) cur.push(at(i / n));
  };
  for (const [, c, args] of d.matchAll(/([Mmhvlqtc])([^Mmhvlqtc]*)/g)) {
    const n = (args.match(/-?\d+/g) ?? []).map(Number);
    const per = { M: 2, m: 2, h: 1, v: 1, l: 2, q: 4, t: 2, c: 6 }[c];
    for (let i = 0; i < n.length; i += per) {
      if (c === 'M' || c === 'm') {
        if (c === 'M') { x = n[i]; y = n[i + 1]; } else { x += n[i]; y += n[i + 1]; }
        cur = [[x, y]]; out.push(cur); ctrl = null;
      } else if (c === 'h') { x += n[i]; cur.push([x, y]); ctrl = null; }
      else if (c === 'v') { y += n[i]; cur.push([x, y]); ctrl = null; }
      else if (c === 'l') { x += n[i]; y += n[i + 1]; cur.push([x, y]); ctrl = null; }
      else if (c === 'q' || c === 't') {
        const x1 = c === 'q' ? x + n[i] : ctrl ? 2 * x - ctrl[0] : x, y1 = c === 'q' ? y + n[i + 1] : ctrl ? 2 * y - ctrl[1] : y;
        const x2 = x + n[i + per - 2], y2 = y + n[i + per - 1], x0 = x, y0 = y;
        pieces(Math.hypot(x0 - 2 * x1 + x2, y0 - 2 * y1 + y2) / 4, t => [
          (1 - t) * (1 - t) * x0 + 2 * t * (1 - t) * x1 + t * t * x2, (1 - t) * (1 - t) * y0 + 2 * t * (1 - t) * y1 + t * t * y2]);
        ctrl = [x1, y1]; x = x2; y = y2;
      } else {
        const x0 = x, y0 = y, [x1, y1, x2, y2, x3, y3] = [x + n[i], y + n[i + 1], x + n[i + 2], y + n[i + 3], x + n[i + 4], y + n[i + 5]];
        pieces(0.75 * Math.max(Math.hypot(x0 - 2 * x1 + x2, y0 - 2 * y1 + y2), Math.hypot(x1 - 2 * x2 + x3, y1 - 2 * y2 + y3)), t => {
          const u = 1 - t;
          return [u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3, u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3];
        });
        ctrl = null; x = x3; y = y3;
      }
    }
  }
  return out;
}

/** The area of a closed row of points. */
function area(p) {
  let a = 0;
  for (let i = 0; i < p.length; i++) { const [x, y] = p[i], [nx, ny] = p[(i + 1) % p.length]; a += x * ny - nx * y; }
  return Math.abs(a / 2);
}

/** A row of points without those that stand less than `eps` off the line between the ones kept (Douglas–Peucker). */
function thinned(p, eps) {
  if (p.length < 3) return p;
  const keep = new Uint8Array(p.length);
  keep[0] = keep[p.length - 1] = 1;
  const todo = [[0, p.length - 1]];
  while (todo.length) {
    const [a, b] = todo.pop();
    const [ax, ay] = p[a], [bx, by] = p[b], dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
    let far = 0, at = -1;
    for (let i = a + 1; i < b; i++) {
      const off = len ? Math.abs((p[i][0] - ax) * dy - (p[i][1] - ay) * dx) / len : Math.hypot(p[i][0] - ax, p[i][1] - ay);
      if (off > far) { far = off; at = i; }
    }
    if (far > eps) { keep[at] = 1; todo.push([a, at], [at, b]); }
  }
  return p.filter((_, i) => keep[i]);
}

/** Closed rows of points as a path of straight segments, in the same compact form as `outline` writes. */
function straightPath(list) {
  let d = '', last = '', cx = 0, cy = 0;
  const put = (c, nums) => { d += (c === last && c !== 'm' && c !== 'M' ? (nums[0] >= 0 ? ' ' : '') : c) + join(nums); last = c; };
  for (const p of list) {
    const q = p.map(([x, y]) => [Math.round(x), Math.round(y)]);
    put(d ? 'm' : 'M', d ? [q[0][0] - cx, q[0][1] - cy] : q[0]);
    [cx, cy] = q[0];
    for (const [x, y] of q.slice(1)) {
      if (x === cx && y === cy) continue;
      if (y === cy) put('h', [x - cx]); else if (x === cx) put('v', [y - cy]); else put('l', [x - cx, y - cy]);
      cx = x; cy = y;
    }
  }
  return d;
}

/**
 * A path too long for the limit, straightened: the mildest of STEPS that brings it within the limit (the last one,
 * if none does). A closed contour is thinned in two halves, between its first point and the one farthest from it.
 */
function straightened(d) {
  const all = polygons(d);
  let best = null;
  for (const [eps, small] of STEPS) {
    const kept = all.filter(p => area(p) >= small).map(p => {
      if (p.length < 4) return p;
      let k = 0, far = -1;
      p.forEach(([x, y], i) => { const off = Math.hypot(x - p[0][0], y - p[0][1]); if (off > far) { far = off; k = i; } });
      return [...thinned(p.slice(0, k + 1), eps).slice(0, -1), ...thinned([...p.slice(k), p[0]], eps).slice(0, -1)];
    }).filter(p => p.length >= 3);
    best = { d: straightPath(kept), step: `${eps}/${small}` };
    if (best.d.length <= LIMIT) break;
  }
  return best;
}

/**
 * The outline at the finest of the precisions that keeps it within the size limit; a name that is over the limit at
 * the coarsest too (its letters are a texture of dots, lines or scratches) is straightened, unless its family is one
 * of those to keep as they are.
 */
function fitted(font, text) {
  let o;
  for (const em of EMS) { o = outline(font, text, em); if (o.d.length <= LIMIT) return o; }
  if (KEEP.includes(text)) return { ...o, kept: true };
  const s = straightened(o.d);
  return s.d.length < o.d.length ? { ...o, d: s.d, step: s.step, was: o.d.length } : o;
}

const rows = catalogue();
console.log(`${rows.length} families; fonts kept in ${STORE}`);
const out = [];
let next = 0;
const worker = async () => {
  while (next < rows.length) {
    const i = next++, row = rows[i];
    const bytes = await nameFont(row);
    const font = opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const missing = [...row[0]].filter(ch => ch !== ' ' && font.charToGlyph(ch).index === 0);
    if (missing.length) throw new Error(`${row[0]}: no glyph for "${missing.join('')}"`);
    out[i] = { family: row[0], ...fitted(font, row[0]) };
  }
};
await Promise.all(Array.from({ length: 6 }, worker));

const tall = out.filter(o => o.top > 1.05 || o.bottom > 0.45).map(o => `${o.family} (${o.top.toFixed(2)} em up, ${o.bottom.toFixed(2)} down)`);
if (tall.length) console.log(`reach beyond the row's line (clipped there a little): ${tall.join(', ')}`);
const big = [...out].sort((a, b) => b.d.length - a.d.length).slice(0, 8).map(o => `${o.family} ${(o.d.length / 1024).toFixed(1)} KB`);
console.log(`largest: ${big.join(', ')}`);
const coarse = out.filter(o => o.em !== EMS[0] && !o.step && !o.kept).map(o => `${o.family} ${o.em}`);
if (coarse.length) console.log(`coarser than ${EMS[0]} units per em: ${coarse.join(', ')}`);
const straight = out.filter(o => o.step).map(o => `${o.family} ${(o.was / 1024).toFixed(1)} → ${(o.d.length / 1024).toFixed(1)} KB (${o.step})`);
if (straight.length) console.log(`straightened (tolerance / smallest contour kept): ${straight.join(', ')}`);
const over = out.filter(o => o.d.length > LIMIT).map(o => `${o.family} ${(o.d.length / 1024).toFixed(1)} KB${o.kept ? ' (kept as it is)' : ''}`);
if (over.length) console.log(`over the limit: ${over.join(', ')}`);

const now = new Date();
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
const text = `/**
 * The names of the Google Fonts families of the catalogue (gfonts.ts), each drawn in its own family: the outline of
 * the letters as one SVG path, the baseline at y = 0, y growing downwards. The font menu shows them, so that it asks
 * the network for nothing. Rows: [family, units per em, width of the name in those units, path].
 *
 * Made by scripts/gfont-previews.mjs on ${today} from ${out.length} families (weight 400 or the nearest). Not edited by
 * hand: run the script again when the catalogue changes.
 */
export const GFONT_PREVIEWS: [string, number, number, string][] = [
${out.map(o => `  [${JSON.stringify(o.family)}, ${o.em}, ${o.width}, ${JSON.stringify(o.d)}],`).join('\n')}
];
`;
const before = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
const same = before.replace(/on \d{4}-\d\d-\d\d/, '') === text.replace(/on \d{4}-\d\d-\d\d/, '');
console.log(`${(text.length / 1024).toFixed(0)} KB${same ? ', nothing changed' : ''}`);
if (!CHECK && !same) { fs.writeFileSync(OUT, text); console.log(`written: ${path.relative(root, OUT)}`); }
