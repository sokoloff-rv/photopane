// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest';
import { installFakeCanvas } from '../helpers/fakecanvas';
import { Layer, newRasterLayer, numberedName } from '../../src/core/layer';
import { Doc } from '../../src/core/document';
import { mergeVisible } from '../../src/core/ops';
import { nextNumberedName } from '../../src/core/util';
import { tAll } from '../../src/i18n';

beforeAll(() => installFakeCanvas());

/** A layer tree: a name for a layer, [name, ...children] for a group. */
type Spec = string | [string, ...Spec[]];
function tree(...spec: Spec[]): Layer {
  const add = (p: Layer, s: Spec) => {
    const l = typeof s === 'string' ? new Layer('raster', s) : new Layer('group', s[0]);
    l.parent = p;
    p.children.push(l);
    if (typeof s !== 'string') for (const c of s.slice(1)) add(l, c as Spec);
  };
  const root = new Layer('group', 'root');
  for (const s of spec) add(root, s);
  return root;
}
const BOTH = { layer: ['Слой', 'Layer'], group: ['Группа', 'Group'] };

describe('numberedName: the name of a new layer or group', () => {
  it('starts at 1 when no layer has the word and a number', () => {
    expect(numberedName(tree(), 'Группа', BOTH.group)).toBe('Группа 1');
    expect(numberedName(tree('Фон'), 'Слой', BOTH.layer)).toBe('Слой 1');
    expect(numberedName(tree('Background', ['Мои фото', 'A']), 'Group', BOTH.group)).toBe('Group 1');
  });

  it('continues after the highest number the document has now, gaps left as they are', () => {
    expect(numberedName(tree('Слой 1'), 'Слой', BOTH.layer)).toBe('Слой 2');
    expect(numberedName(tree(['Группа 1'], 'Фон', ['Группа 3']), 'Группа', BOTH.group)).toBe('Группа 4');
    expect(numberedName(tree('Слой 7', 'Слой 2'), 'Слой', BOTH.layer)).toBe('Слой 8');
  });

  it('gives a number again once the layer that had it is gone (its creation undone)', () => {
    const root = tree('Фон');
    const g = new Layer('group', numberedName(root, 'Группа', BOTH.group));
    expect(g.name).toBe('Группа 1');
    g.parent = root; root.children.push(g);
    expect(numberedName(root, 'Группа', BOTH.group)).toBe('Группа 2');
    root.children.pop();
    expect(numberedName(root, 'Группа', BOTH.group)).toBe('Группа 1');
  });

  it('counts layers inside groups, at any depth', () => {
    expect(numberedName(tree(['Группа 1', ['Группа 2', ['Группа 5', 'Слой 9']]]), 'Группа', BOTH.group)).toBe('Группа 6');
    expect(numberedName(tree(['Группа 1', ['Группа 2', ['Группа 5', 'Слой 9']]]), 'Слой', BOTH.layer)).toBe('Слой 10');
  });

  it('counts names given in either language, and names in the language asked for', () => {
    expect(numberedName(tree('Layer 3', 'Слой 1'), 'Слой', BOTH.layer)).toBe('Слой 4');
    expect(numberedName(tree('Слой 5', 'Layer 2'), 'Layer', BOTH.layer)).toBe('Layer 6');
    expect(numberedName(tree(['Group 2']), 'Группа', BOTH.group)).toBe('Группа 3');
    // (only the words given count: without the other language its names are not looked at)
    expect(numberedName(tree('Layer 3'), 'Слой', ['Слой'])).toBe('Слой 1');
  });

  it('counts only the word, a space and a number: other names, copies and other words are not counted', () => {
    const root = tree('Слой 3 копия', 'Слой', 'Слой 2a', 'Слой  4', 'слой 5', 'Мой Слой 6', 'Слой -7', 'Слой 1.5', 'Слои 8', 'Группа 9');
    expect(numberedName(root, 'Слой', BOTH.layer)).toBe('Слой 1');
    // (each word counts its own names: groups do not move the layers' numbers, shapes of one kind another's)
    expect(numberedName(tree('Прямоугольник 2', 'Эллипс 4'), 'Прямоугольник', ['Прямоугольник', 'Rectangle'])).toBe('Прямоугольник 3');
  });

  it('a name with a number too long to be one given is not counted (no «Слой 1e+21»)', () => {
    expect(numberedName(tree('Слой 99999999999999999999999', 'Слой 2'), 'Слой', BOTH.layer)).toBe('Слой 3');
    expect(numberedName(tree('Слой 999999999'), 'Слой', BOTH.layer)).toBe('Слой 1000000000');
  });

  it('leading zeros are read as the number', () => {
    expect(numberedName(tree('Слой 007'), 'Слой', BOTH.layer)).toBe('Слой 8');
  });

  it('a new document numbers on from its first layer: «Layer 1» of a transparent one, none of «Background»', () => {
    expect(numberedName(Doc.blank('T', 10, 10, null).root, 'Layer', BOTH.layer)).toBe('Layer 2');
    expect(numberedName(Doc.blank('W', 10, 10, '#fff').root, 'Layer', BOTH.layer)).toBe('Layer 1');
  });
});

describe('nextNumberedName: a numbered name not used yet among a list of names', () => {
  it('offers the number after the highest one saved, so a name is never offered twice (Adjust presets)', () => {
    const PRESET = ['Пресет', 'Preset'];
    expect(nextNumberedName([], 'Пресет', PRESET)).toBe('Пресет 1');
    // («Пресет 1» deleted, «Пресет 2» left: the count of presets plus one would offer «Пресет 2» again)
    expect(nextNumberedName(['Пресет 2'], 'Пресет', PRESET)).toBe('Пресет 3');
    expect(nextNumberedName(['Пресет 1', 'Тёплый', 'Пресет 4'], 'Пресет', PRESET)).toBe('Пресет 5');
    expect(nextNumberedName(['Preset 2', 'Пресет 1'], 'Пресет', PRESET)).toBe('Пресет 3');
    expect(nextNumberedName(['Пресет 3'], 'Preset', PRESET)).toBe('Preset 4');
    expect(nextNumberedName(['Пресет 3 копия', 'Мой пресет 9'], 'Пресет', PRESET)).toBe('Пресет 1');
  });

  it('takes any list of names, a generator too', () => {
    function* names() { yield 'Layer 1'; yield 'Layer 5'; }
    expect(nextNumberedName(names(), 'Layer', ['Layer'])).toBe('Layer 6');
  });
});

describe('Merge Visible and the name of its result', () => {
  /** A white document with layers «Layer 1», «Layer 2», «Layer 3» over its background; `hidden` ones switched off. */
  function doc(...hidden: string[]) {
    const d = Doc.blank('T', 10, 10, '#fff');
    for (const n of ['Layer 1', 'Layer 2', 'Layer 3']) { const l = newRasterLayer(n, 10, 10); l.visible = !hidden.includes(n); d.add(l, d.root.children[d.root.children.length - 1]); }
    return d;
  }

  it('gives back the merged layer, unnamed, in place of the visible layers; named after the merge it is «Layer 1»', () => {
    const d = doc();
    const m = mergeVisible(d)!;
    expect(m.name).toBe('');
    expect(d.root.children).toEqual([m]);
    expect(numberedName(d.root, 'Layer', BOTH.layer)).toBe('Layer 1');
  });

  it('keeps the hidden layers: named after the merge, the result is numbered after them', () => {
    const d = doc('Layer 2');
    const m = mergeVisible(d)!;
    expect(d.root.children.map(l => l.name)).toEqual(['', 'Layer 2']);
    m.name = numberedName(d.root, 'Layer', BOTH.layer);
    expect(m.name).toBe('Layer 3');
  });

  it('gives back null when no layer is visible, and changes nothing', () => {
    const d = doc('Layer 1', 'Layer 2', 'Layer 3');
    d.root.children[0].visible = false;
    expect(mergeVisible(d)).toBeNull();
    expect(d.layers.map(l => l.name)).toEqual(['Background', 'Layer 1', 'Layer 2', 'Layer 3']);
  });
});

describe('tAll: the words of the automatic names in both languages', () => {
  it('gives the Russian and the English word of each', () => {
    expect(tAll('layers.layer')).toEqual(['Слой', 'Layer']);
    expect(tAll('layers.groupName')).toEqual(['Группа', 'Group']);
    expect(tAll('shape.rect')).toEqual(['Прямоугольник', 'Rectangle']);
    expect(tAll('tool.text')).toEqual(['Текст', 'Type']);
    expect(tAll('adj.preset')).toEqual(['Пресет', 'Preset']);
    expect(tAll('no.such.key')).toEqual(['no.such.key']);
  });
});
