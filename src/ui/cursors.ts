import { iconCursor } from './icons';

// Give every pointer an explicit size in CSS pixels and a hotspot in the same coordinate system.
// Keep the keyword last in case the browser cannot display the image.
function cursor(body: string, fallback: string, x = 12, y = 12) {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" ' +
    'fill="#111" stroke="#fff" stroke-width="1.25" stroke-linejoin="round" stroke-linecap="round">' + body + '</svg>';
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${x} ${y}, ${fallback}`;
}

const arrow = '<path d="M1.5 1.5V17l4-3.6 2.6 5.8 2.6-1.2-2.6-5.6h5.5Z"/>';
const cross = 'M12 3.5v4M12 16.5v4M3.5 12h4M16.5 12h4';
const hand = (path: string, fallback: string, x = 12, y = 12) =>
  cursor(`<path d="${path}"/>`, fallback, x, y);

function resize(degrees: number, fallback: string) {
  return cursor(`<path transform="rotate(${degrees} 12 12)" d="M1 12l6-5v3.5h10V7l6 5-6 5v-3.5H7V17Z"/>`, fallback);
}

const shapes: Record<string, string> = {
  default: cursor(arrow, 'default', 1, 1),
  copy: cursor(arrow + '<path d="M16 12h3v4h4v3h-4v4h-3v-4h-4v-3h4Z"/>', 'copy', 1, 1),
  progress: cursor(arrow + '<circle cx="17" cy="17" r="6"/><path d="M17 13v4l3 1" fill="none"/>', 'progress', 1, 1),
  // Slim arms with a centred dot leave a clear gap around the target pixel.
  crosshair: cursor(`<path d="${cross}" fill="none" stroke-width="2.6"/><circle cx="12" cy="12" r="1.05" fill="none" stroke-width="1.2"/><path d="${cross}" fill="none" stroke="#111" stroke-width="1.2"/><circle cx="12" cy="12" r="0.95" stroke="none"/>`, 'crosshair'),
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

/** Tools can also supply their own arrow and badge, or hide the pointer to paint a brush tip. */
export function cursorCss(name: string) {
  return shapes[name] ?? name;
}

export function initCursors() {
  for (const [name, value] of Object.entries(shapes)) document.documentElement.style.setProperty('--cursor-' + name, value);
}
