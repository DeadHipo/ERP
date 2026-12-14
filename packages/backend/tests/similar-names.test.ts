import { describe, expect, it } from 'vitest';
import { similarNames } from '../scripts/mvp/lib';

// D-363: the Main loader lists the pseudonyms that read like an unknown nickname instead of making a second owner and
// pseudonym for another spelling of a known person (D-356). Synthetic names.

describe('similarNames (D-363)', () => {
  const registry = ['MC Synth de Teste', 'Synth Artist', 'DJ Other', 'Abc'];
  it('the same letters and digits without spaces, marks and case', () => {
    expect(similarNames('mc synth  de-teste', registry)).toEqual(['MC Synth de Teste']);
    expect(similarNames('MCSynthDeTeste', registry)).toEqual(['MC Synth de Teste']);
  });
  it('one edit away for names of six characters or more; short names only when equal', () => {
    expect(similarNames('Synth Artst', registry)).toEqual(['Synth Artist']); // a letter missing
    expect(similarNames('Synth Artisst', registry)).toEqual(['Synth Artist']); // a letter too many
    expect(similarNames('Synth Artast', registry)).toEqual(['Synth Artist']); // a letter replaced
    expect(similarNames('Abd', registry)).toEqual([]);
    expect(similarNames('a b c', registry)).toEqual(['Abc']);
  });
  it('nothing alike, an empty name', () => {
    expect(similarNames('Entirely New Name', registry)).toEqual([]);
    expect(similarNames('  ', registry)).toEqual([]);
  });
});
