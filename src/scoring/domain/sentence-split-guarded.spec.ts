import { splitSentencesGuarded } from './sentence-split-guarded';

describe('splitSentencesGuarded', () => {
  it('does NOT split on "Dr.", "Mr.", "U.S.", etc. — regression test for the real over-split bug', () => {
    const text = 'Dr. Smith spoke to U.S. officials yesterday. The meeting lasted two hours.';
    const sentences = splitSentencesGuarded(text);
    expect(sentences).toHaveLength(2);
    expect(sentences[0]).toBe('Dr. Smith spoke to U.S. officials yesterday.');
    expect(sentences[1]).toBe('The meeting lasted two hours.');
  });

  it('does NOT split on a decimal number like "$4.2 billion"', () => {
    const text = 'The deal was worth $4.2 billion. Analysts were surprised.';
    const sentences = splitSentencesGuarded(text);
    expect(sentences).toHaveLength(2);
    expect(sentences[0]).toBe('The deal was worth $4.2 billion.');
  });

  it('still splits on genuine sentence boundaries', () => {
    const text = 'This is one sentence. This is another! Is this a third?';
    expect(splitSentencesGuarded(text)).toHaveLength(3);
  });

  it('restores the real "." in abbreviations and decimals, does not leave a placeholder behind', () => {
    const text = 'Dr. Smith met with Prof. Jones about a $1.5 million grant.';
    const sentences = splitSentencesGuarded(text);
    expect(sentences).toHaveLength(1);
    expect(sentences[0]).toBe('Dr. Smith met with Prof. Jones about a $1.5 million grant.');
    expect(sentences[0]).not.toContain('DOT');
  });

  it('handles multiple abbreviations in the same sentence without corrupting real spaces', () => {
    const text = 'The U.K. and U.S. signed a deal. It was historic.';
    const sentences = splitSentencesGuarded(text);
    expect(sentences).toHaveLength(2);
    expect(sentences[0]).toBe('The U.K. and U.S. signed a deal.');
  });

  it('returns an empty array for empty input', () => {
    expect(splitSentencesGuarded('')).toEqual([]);
  });

  it('does NOT split on a multi-period initialism like "U.S.A." — a fixed single-abbreviation list would miss its trailing period', () => {
    const text = 'The U.S.A. is a large country. It has fifty states.';
    const sentences = splitSentencesGuarded(text);
    expect(sentences).toHaveLength(2);
    expect(sentences[0]).toBe('The U.S.A. is a large country.');
    expect(sentences[1]).toBe('It has fifty states.');
  });

  it('does NOT split on "Ph.D."', () => {
    const text = 'She earned a Ph.D. in physics last year. The ceremony was in May.';
    const sentences = splitSentencesGuarded(text);
    expect(sentences).toHaveLength(2);
    expect(sentences[0]).toBe('She earned a Ph.D. in physics last year.');
  });
});
