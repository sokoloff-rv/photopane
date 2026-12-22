/**
 * Where a layer with a new area drawn around a picture (Crop's «Extend with AI» and «Content-Aware») meets the picture.
 * Every layer is resampled by itself: if the new one ended exactly where the picture does, another size or a turn would
 * leave a half transparent line between the two. So it goes on by OVERLAP pixels where the picture is opaque, with the
 * picture's own pixels, which changes nothing in how it looks.
 */

/** What it takes for a photo of 24 MP, extended to some 8000 px, to be reduced to 1080 px without a trace (15 in Chromium, 9 in WebKit). */
export const OVERLAP = 16;

/**
 * `on`, 1 for each pixel of a w × h picture that is drawn anew, gets 2 for those the layer goes on over: opaque in
 * `picture` (RGBA), and within OVERLAP pixels of one drawn, along the rows and the columns.
 */
export function goOnOver(on: Uint8Array, picture: Uint8ClampedArray, w: number, h: number) {
  // (what is on is carried on along the rows, marked 2, then all of that along the columns, marked 3; each there and back)
  const left = new Uint8Array(w);
  const step = (i: number, k: number, mark: number) => {
    if (on[i] && on[i] < mark) left[k] = OVERLAP; else if (left[k]) { on[i] = mark; left[k]--; }
  };
  for (let y = 0; y < h; y++) {
    left[0] = 0;
    for (let x = 0; x < w; x++) step(y * w + x, 0, 2);
    left[0] = 0;
    for (let x = w - 1; x >= 0; x--) step(y * w + x, 0, 2);
  }
  left.fill(0);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) step(y * w + x, x, 3);
  left.fill(0);
  for (let y = h - 1; y >= 0; y--) for (let x = 0; x < w; x++) step(y * w + x, x, 3);
  for (let i = 0; i < on.length; i++) if (on[i] > 1) on[i] = picture[i * 4 + 3] === 255 ? 2 : 0;
}
