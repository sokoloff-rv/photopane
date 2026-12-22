import { iconCursor } from './icons';

// Give every pointer an explicit size in CSS pixels and a hotspot in the same coordinate system.
// Keep the keyword last in case the browser cannot display the image.
function cursor(body: string, fallback: string, x = 12, y = 12) {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" ' +
    'fill="#111" stroke="#fff" stroke-width="1.25" stroke-linejoin="round" stroke-linecap="round">' + body + '</svg>';
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${x} ${y}, ${fallback}`;
}

const arrow = '<path d="M1.5 1.5V17l4-3.6 2.6 5.8 2.6-1.2-2.6-5.6h5.5Z"/>';
const cross = 'M11.25 2h1.5v6h-1.5zM11.25 16h1.5v6h-1.5zM2 11.25h6v1.5H2zM16 11.25h6v1.5h-6zM11.25 11.25h1.5v1.5h-1.5z';
const hand = (path: string, fallback: string, x = 12, y = 12) =>
  cursor(`<path d="${path}"/>`, fallback, x, y);

function resize(degrees: number, fallback: string) {
  return cursor(`<path transform="rotate(${degrees} 12 12)" d="M1 12l6-5v3.5h10V7l6 5-6 5v-3.5H7V17Z"/>`, fallback);
}

const shapes: Record<string, string> = {
  default: cursor(arrow, 'default', 1, 1),
  copy: cursor(arrow + '<path d="M16 12h3v4h4v3h-4v4h-3v-4h-4v-3h4Z"/>', 'copy', 1, 1),
  progress: cursor(arrow + '<circle cx="17" cy="17" r="6"/><path d="M17 13v4l3 1" fill="none"/>', 'progress', 1, 1),
  // Slim arms with a centred dot; the white stroke sits underneath so the core stays dark.
  crosshair: cursor(`<path d="${cross}" fill="none" stroke-width="2"/><path d="${cross}" stroke="none"/>`, 'crosshair'),
  move: cursor('<path d="M12 1l4 5h-2.5v4.5H18V8l5 4-5 4v-2.5h-4.5V18H16l-4 5-4-5h2.5v-4.5H6V16l-5-4 5-4v2.5h4.5V6H8Z"/>', 'move'),
  rotate: cursor('<path d="M5 16 1 10H3.25A9 9 0 1 1 12 21a1.5 1.5 0 0 1 0-3A6 6 0 1 0 6.35 10H9Z"/>', 'crosshair'),
  'ew-resize': resize(0, 'ew-resize'),
  'ns-resize': resize(90, 'ns-resize'),
  'nwse-resize': resize(45, 'nwse-resize'),
  'nesw-resize': resize(135, 'nesw-resize'),
  text: cursor('<path d="M7 1.5h10v3h-3.5v15H17v3H7v-3h3.5v-15H7Z"/>', 'text'),
  grab: hand('M6 13 5 6a1.8 1.8 0 0 1 3.5-.5L9 10V3a1.8 1.8 0 0 1 3.6 0v7l.6-6a1.8 1.8 0 0 1 3.6.5L16 11l1.5-4a1.7 1.7 0 0 1 3.3 1l-2 9-3 5H9l-7-9a1.8 1.8 0 0 1 2.6-2.4Z', 'grab'),
  grabbing: hand('M6 12V8a1.8 1.8 0 0 1 3.6 0v2-4a1.8 1.8 0 0 1 3.6 0v4-3a1.8 1.8 0 0 1 3.6 0v4-2a1.8 1.8 0 0 1 3.6 0v6l-3.5 6H9L3 14a2 2 0 0 1 3-2Z', 'grabbing'),
  pointer: hand('M8 14V3a1.8 1.8 0 0 1 3.6 0v7a1.8 1.8 0 0 1 3.5.3v1a1.7 1.7 0 0 1 3.4.3v1a1.6 1.6 0 0 1 3.2.3L21 17l-2.5 5h-9L3 13a1.8 1.8 0 0 1 2.5-2.3Z', 'pointer', 10, 1),
};

export const eyedropper = iconCursor('eyedropper', 2, 22);

/* ---------- the desktop app on a scaled screen ---------- */
// The web views of the macOS and Linux apps may draw a pointer given as an SVG at one dot to a CSS pixel; on a Retina
// or another scaled screen the system enlarges it, and it shows its squares (WKWebView with a WebKit older than Safari
// 26.5's, WebKitGTK before 2.54.3). Browsers mostly draw it in the screen's own dots, and so does the Windows app's
// WebView2: there the pictures stay as they are.

/** A pointer as this app's web view shows it sharp; elsewhere, and until that is known, as it is. */
let sharp = (css: string) => css;
const listeners: (() => void)[] = [];
const changed = () => { for (const f of listeners) f(); };
/** Calls `f` when cursorCss gives other pointers than before (their sharp pictures are drawn, a screen of another scale). */
export function onCursorsChange(f: () => void) { listeners.push(f); }

/** The SVG of a pointer, what follows it (its hotspot and keyword) and the keyword alone. */
const PICTURE = /^url\("(data:image\/svg[^"]+)"\)( \d+ \d+, ([a-z-]+))$/;

async function drawnTwiceAsLarge(svg: string) {
  const image = new Image();
  image.src = svg;
  await image.decode();
  const c = document.createElement('canvas');
  c.width = image.width * 2; c.height = image.height * 2;
  c.getContext('2d')!.drawImage(image, 0, 0, c.width, c.height);
  return c.toDataURL();
}

/**
 * macOS: beside the SVG, a picture of twice its size for Retina screens; the web view takes the one for the screen the
 * window is on. (A PNG: the newest WebKits show an SVG of twice the size twice as large.) Drawn once for each pointer;
 * till then, or should it fail, the SVG alone.
 */
function withRetinaPictures() {
  const made = new Map<string, string>();
  let drawing = 0;
  return (css: string) => {
    const [, svg, rest] = PICTURE.exec(css) ?? [];
    if (!svg) return css;
    if (!made.has(css)) {
      made.set(css, css);
      drawing++;
      void drawnTwiceAsLarge(svg)
        .then(png => { made.set(css, `-webkit-image-set(url("${svg}") 1x, url("${png}") 2x)${rest}`); })
        .catch(e => console.warn('PhotoPane: pointer', e))
        .then(() => { if (!--drawing) changed(); });
    }
    return made.get(css)!;
  };
}

/**
 * Linux: an older WebKitGTK takes no picture for a scaled screen either (it shows one of twice the size twice as large),
 * so there the system's own pointers stand in, by the keyword each picture has: sharp at any scale. Only the rotation
 * arrow stays a picture: the system has none, and its keyword, a crosshair, says something else.
 */
function orSystemPointers() {
  const scaled = matchMedia('(-webkit-min-device-pixel-ratio: 1.01)');
  let drawsSharp = false;
  scaled.addEventListener('change', changed);
  void import('@tauri-apps/api/core').then(({ invoke }) => invoke<string>('web_view_version')).then(v => {
    const [major, minor, patch] = v.split('.').map(Number);
    drawsSharp = major * 1e6 + minor * 1e3 + patch >= 2_054_003;
    if (drawsSharp) changed();
  }).catch(e => console.warn('PhotoPane: web view version', e));
  return (css: string) => (drawsSharp || !scaled.matches || css === shapes.rotate ? css : PICTURE.exec(css)?.[3] ?? css);
}

/** Tools can also supply their own arrow and badge, or hide the pointer to paint a brush tip. */
export function cursorCss(name: string) {
  return sharp(shapes[name] ?? name);
}

/** The interface's pointers, as the variables of styles.css (--cursor-default…). */
export function initCursors() {
  if ((window as any).__TAURI_INTERNALS__) {
    const system = navigator.platform || navigator.userAgent;
    if (/mac/i.test(system)) sharp = withRetinaPictures();
    else if (/linux/i.test(system)) sharp = orSystemPointers();
  }
  const set = () => {
    for (const [name, css] of Object.entries({ ...shapes, eyedropper })) document.documentElement.style.setProperty('--cursor-' + name, cursorCss(css));
  };
  onCursorsChange(set);
  set();
}
