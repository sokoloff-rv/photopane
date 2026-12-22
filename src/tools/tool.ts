import { app } from '../app';
import type { CtxItem } from '../ui/contextmenu';

export interface PEvent {
  x: number; y: number;      // document coordinates (float)
  sx: number; sy: number;    // viewport coordinates (css px)
  shift: boolean; alt: boolean; ctrl: boolean;
  button: number;
  pressure: number;
  pen: boolean;
  cancelled?: boolean;
}

export type PointerPosition = Pick<PEvent, 'x' | 'y' | 'sx' | 'sy' | 'shift' | 'alt' | 'ctrl'>;

export abstract class Tool<O extends Record<string, any> = Record<string, any>> {
  abstract readonly id: string;
  abstract readonly iconName: string;
  /** Shortcut key (KeyboardEvent.code letter), this tool's alone (each tool has its own button); '' for none. */
  readonly key: string = '';
  cursor = 'crosshair';
  cursorAt?(p: PointerPosition): string;
  /** Not yet implemented — button visible but shows a "coming soon" note. */
  implemented = true;
  o: O;

  constructor(defaults: O) {
    this.o = { ...defaults };
  }

  /** Load persisted options (called by app after construction). */
  loadOptions(saved: any) { if (saved) Object.assign(this.o, saved); }
  set<K extends keyof O>(k: K, v: O[K]) {
    const ic = this.iconName;
    this.o[k] = v; app.saveSettings();
    // (the status bar's hint goes by the options too: a square or an ellipse, a lasso's type)
    app.update('status');
    // a type change (rectangle/ellipse, lasso type) shows on the toolbar at once
    if (this.iconName !== ic) app.toolbar.render();
  }

  /**
   * The status bar's hint for the tool as it is now: by its kind and by what is under way (a lasso's outline begun, a text
   * being edited), a text of its own for each. Asked for with every redraw (StatusBar.renderHint).
   */
  get hintKey() { return 'hint.' + this.id; }
  get nameKey() { return 'tool.' + this.id; }

  /** Diameter of brush outline in document px (0 = no outline cursor). */
  brushSize(): number { return 0; }

  down(_e: PEvent) {}
  move(_e: PEvent) {}
  up(_e: PEvent) {}
  hover(_e: PEvent) {}
  hoverLeave() {}
  dblclick(_e: PEvent) {}
  keydown(_e: KeyboardEvent): boolean { return false; }
  keyup(_e: KeyboardEvent) {}
  /** Draw overlay, `g` is in viewport css-pixel space. */
  overlay(_g: CanvasRenderingContext2D) {}
  options(): (HTMLElement | null)[] { return []; }
  /** The tool's own menu for a right click in the canvas, shown in place of the usual one; null: the usual one. */
  contextMenu(): CtxItem[] | null { return null; }
  activate() {}
  /**
   * The user has changed the foreground or background colour (app.setColor, X, D…); `fg`: the foreground colour was
   * set (perhaps to the colour it had).
   */
  colorsChanged(_fg: boolean) {}
  /**
   * What a colour picked in the colour picker opened now is for, taken as the picker opens (ui/colorpicker.ts
   * pickTarget): the tool's work under way then (the text being edited); null when there is none.
   */
  colorTarget(): unknown { return null; }
  /**
   * What had the keyboard has lost it (app.ts), or what had taken it from the tool has closed with nothing picked: the
   * colour picker (Cancel, Esc, its ×), a popup or a menu (ui/contextmenu.ts: the font menu, a tool button's menu, the
   * hidden tools' list…). The tool may take it, if nothing else has it now.
   */
  keyboardBack() {}
  /** Called after the view was panned/zoomed. */
  viewChanged() {}
  /**
   * The picture is shown in another view now (Compare ended with the right pane's picture kept: it goes on in the one
   * view left), with what the tool has under way in it.
   */
  paneMoved() {}
  deactivate() { this.cancel(); }
  cancel() {}
  /**
   * The work moves elsewhere (another picture, a command from the menu, the document closes): what is under way
   * is finished as Enter would finish it where the tool has such a step (a transform is applied), else dropped.
   */
  finish() { this.cancel(); }
  /**
   * Ctrl+S: work that goes on after it (a text being typed) becomes a History step as it is so far, and true is
   * returned. False: there is none, and the command finishes what the tool has under way, as any command does.
   */
  stepSoFar(): boolean { return false; }
  /** Is an operation in progress that blocks switching documents etc. */
  busy() { return false; }
  /**
   * Undo (Ctrl+Z, the menu, the History panel) asks the tool first: a step of its own is taken back (the lasso's
   * last point, or its outline closed a moment ago opened again). True if it took one; else History steps back.
   */
  undo(): boolean { return false; }
  /** Whether undo() has a step to take now (Undo is available then even with nothing to undo in History). */
  canUndo(): boolean { return false; }
}
