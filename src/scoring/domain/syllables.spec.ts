import { countSyllables } from './syllables';

describe('countSyllables', () => {
  it('counts 1 syllable for short/simple words', () => {
    expect(countSyllables('cat')).toBe(1);
    expect(countSyllables('the')).toBe(1);
    expect(countSyllables('dog')).toBe(1);
  });

  it('counts multiple syllables for common longer words', () => {
    expect(countSyllables('editorial')).toBeGreaterThanOrEqual(4);
    expect(countSyllables('reading')).toBe(2);
    expect(countSyllables('happy')).toBe(2);
  });

  it('never returns 0 for a non-empty word', () => {
    expect(countSyllables('strengths')).toBeGreaterThanOrEqual(1);
    expect(countSyllables('a')).toBeGreaterThanOrEqual(1);
  });

  it('returns 0 for empty/non-alphabetic input', () => {
    expect(countSyllables('')).toBe(0);
    expect(countSyllables('123')).toBe(0);
  });

  it('strips punctuation before counting', () => {
    expect(countSyllables('cat,')).toBe(1);
    expect(countSyllables('"editorial"')).toBeGreaterThanOrEqual(4);
  });
});
