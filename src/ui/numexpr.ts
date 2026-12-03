/**
 * The number typed into a numeric field, which may be simple arithmetic, as in Photoshop and Figma: «1920*2»,
 * «300 + 50», «(10+5)/3», «-4». It takes + − * / (and ×), parentheses, a decimal point or comma, and spaces; a unit
 * after a number («50%», «4 px», «45°») is the field's own and is skipped. Null when the text is not such an
 * expression, divides by zero, or gives no finite number: the field keeps its value then. The field rounds and
 * clamps the result by its own rules. (A small parser of its own: no eval.)
 */
export function evalNumber(text: string): number | null {
  const s = text;
  let i = 0;
  const FAIL = {};
  const fail = (): never => { throw FAIL; };
  /** the next character after any spaces ('' at the end) */
  const peek = () => { while (i < s.length && /\s/.test(s[i])) i++; return s.charAt(i); };
  const take = (re: RegExp) => { const m = re.exec(s.slice(i)); if (m) i += m[0].length; return m?.[0] ?? null; };
  const primary = (): number => {
    let v: number;
    if (peek() === '(') { i++; v = sum(); if (peek() !== ')') fail(); i++; }
    // (with an exponent, «1e3»: a value of 1e21 or more is shown so)
    else { const n = take(/^(\d+[.,]?\d*|[.,]\d+)(e[+-]?\d+)?/i); if (n === null) fail(); v = parseFloat(n!.replace(',', '.')); }
    peek(); take(/^(%|°|[a-zа-яё]+\.?)/i);   // a unit: «%», «°», «px», «пикс.»
    return v;
  };
  const unary = (): number => {
    const c = peek();
    if (c === '-' || c === '−') { i++; return -unary(); }
    if (c === '+') { i++; return unary(); }
    return primary();
  };
  const product = (): number => {
    let v = unary();
    for (;;) {
      const c = peek();
      if (c === '*' || c === '×') { i++; v *= unary(); }
      else if (c === '/') { i++; const d = unary(); if (d === 0) fail(); v /= d; }
      else return v;
    }
  };
  const sum = (): number => {
    let v = product();
    for (;;) {
      const c = peek();
      if (c === '+') { i++; v += product(); }
      else if (c === '-' || c === '−') { i++; v -= product(); }
      else return v;
    }
  };
  try {
    const v = sum();
    return peek() === '' && Number.isFinite(v) ? v : null;
  } catch (e) {
    // (a very deep nesting of brackets overflows the stack: not a number either)
    if (e === FAIL || e instanceof RangeError) return null;
    throw e;
  }
}

/**
 * A text field for a number in place of the browser's number field, which cannot hold arithmetic. When it is left
 * or Enter is pressed, an expression in it is worked out and the result put in its place, and text that is not a
 * number is replaced by the value it had (each with an input event), before the field's own change handler, added
 * after this, reads it. ↑ ↓ (with Shift by 10) and the mouse wheel over the focused field step the value, as they
 * did in the number field.
 */
export function numberInput(i: HTMLInputElement, min = -Infinity, max = Infinity, step = 1): HTMLInputElement {
  i.type = 'text';
  const fire = (type: string) => i.dispatchEvent(new Event(type, { bubbles: true }));
  /** the value to put back when what is typed is not a number */
  let last = i.value;
  i.addEventListener('focus', () => { last = i.value; });
  /** shows the value (without floating-point tails such as 0.30000000000000004); false when it is already shown */
  const put = (v: number) => {
    const s = String(+v.toFixed(4));
    last = s;
    if (s === i.value) return false;
    i.value = s; fire('input');
    return true;
  };
  i.addEventListener('change', () => {
    const v = evalNumber(i.value);
    if (v !== null) put(v);
    else if (i.value !== last) { i.value = last; fire('input'); }
  });
  const stepBy = (n: number) => {
    const v = Math.min(max, Math.max(min, (evalNumber(i.value) ?? 0) + n * step));
    if (put(v)) fire('change');
  };
  i.addEventListener('keydown', e => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    stepBy((e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1));
  });
  // one step per notch of a wheel (a line, or about 50 px of scrolling): a trackpad's long glide moves it a few
  let wheel = 0;
  i.addEventListener('wheel', e => {
    if (document.activeElement !== i || !e.deltaY) return;
    e.preventDefault();
    if (e.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) { wheel = 0; stepBy(e.deltaY < 0 ? 1 : -1); return; }
    if (Math.sign(e.deltaY) !== Math.sign(wheel)) wheel = 0;
    wheel += e.deltaY;
    if (Math.abs(wheel) < 50) return;
    stepBy(wheel < 0 ? 1 : -1);
    wheel = 0;
  }, { passive: false });
  return i;
}
