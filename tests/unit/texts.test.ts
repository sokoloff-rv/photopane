// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { t, setLang, type Lang } from '../../src/i18n';

/** A text of the interface in both languages, [Russian, English]. */
const both = (key: string): [string, string] => (['ru', 'en'] as Lang[]).map(l => { setLang(l); return t(key); }) as [string, string];

describe('interface texts', () => {
  it('Help → Check for Updates has no ellipsis: it checks at once, with nothing to fill in first', () => {
    expect(both('cmd.checkUpdates')).toEqual(['Проверить обновления', 'Check for Updates']);
  });
});
