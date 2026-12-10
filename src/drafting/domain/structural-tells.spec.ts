import { buildStructuralTellsWarning, checkStructuralTells } from './structural-tells';

const para = (...texts: string[]) => texts.join('\n\n');

describe('checkStructuralTells — pivot openers', () => {
  it('passes when no paragraph opens with a pivot adverb', () => {
    const body = para(
      'PlayStation Store listings show a 05:00 UTC unlock on November 19.',
      'The same timestamp maps to midnight in New York and 9 p.m. in Los Angeles.',
      'Xbox listings carry only a date, with no hour attached.',
    );
    const result = checkStructuralTells(body);
    expect(result.pivotOpenerCount).toBe(0);
    expect(result.passed).toBe(true);
  });

  it('flags when 3+ body paragraphs open with a pivot adverb (the first paragraph is exempt)', () => {
    const body = para(
      'Rockstar announced the date in June.',
      'Notably, the US store lists one timestamp.',
      'Importantly, pre-load opens on November 12.',
      'Of course, the UK time is still unconfirmed.',
    );
    const result = checkStructuralTells(body);
    expect(result.pivotOpenerCount).toBe(3);
    expect(result.passed).toBe(false);
    expect(buildStructuralTellsWarning(result)).toContain('rhetorical-pivot');
  });

  it('passes when only one or two paragraphs open with a pivot adverb', () => {
    const body = para(
      'Rockstar announced the date in June.',
      'Notably, the US store lists one timestamp.',
      'The UK time is still unconfirmed, and store trackers disagree.',
    );
    expect(checkStructuralTells(body).passed).toBe(true);
  });

  it('detects pivot openers on paragraphs introduced by a markdown header', () => {
    const body = para(
      '# Unlock times',
      '## US',
      'Notably, the US store lists one timestamp.',
      '## UK',
      'Importantly, the UK listing says midnight GMT.',
      '## Europe',
      'Clearly, the European stamps vary by country.',
    );
    const result = checkStructuralTells(body);
    expect(result.pivotOpenerCount).toBe(3);
    expect(result.passed).toBe(false);
  });
});

describe('checkStructuralTells — closer formulas', () => {
  it('flags a final paragraph that opens with a closer formula', () => {
    const body = para(
      'The US unlocks at midnight Eastern on November 19.',
      'Pre-load starts November 12.',
      'Ultimately, the choice of when to play is a personal one.',
    );
    const result = checkStructuralTells(body);
    expect(result.closerFormula).toBe(true);
    expect(result.passed).toBe(false);
    expect(buildStructuralTellsWarning(result)).toContain('closer formula');
  });

  it.each([
    'At the end of the day, players just want a date.',
    'The bottom line is simple: midnight Eastern.',
    'So where does that leave us? Waiting for November.',
  ])('flags closer variant: %s', (closer) => {
    const body = para('Body paragraph one with real content.', 'Body paragraph two with more content.', closer);
    expect(checkStructuralTells(body).closerFormula).toBe(true);
  });

  it('does NOT flag a substantive final paragraph', () => {
    const body = para(
      'The US unlocks at midnight Eastern on November 19.',
      'Rockstar has not confirmed an unlock hour, so the store stamps are the best evidence available.',
    );
    expect(checkStructuralTells(body).closerFormula).toBe(false);
  });
});

describe('checkStructuralTells — boilerplate headers', () => {
  it('flags generic boilerplate section headers', () => {
    const body = para(
      '# GTA 6 unlock times',
      'The US unlocks at midnight Eastern on November 19.',
      '## Who it\'s for:',
      'Players planning their midnight download.',
      '## The takeaway',
      'Midnight Eastern, 9 p.m. Pacific.',
    );
    const result = checkStructuralTells(body);
    expect(result.boilerplateHeaders).toContain("Who it's for:");
    expect(result.boilerplateHeaders).toContain('The takeaway');
    expect(result.passed).toBe(false);
  });

  it('does NOT flag a substantive header', () => {
    const body = para(
      '# GTA 6 unlock times by US time zone',
      'Midnight Eastern on November 19.',
      '## Why the Xbox listing shows no hour',
      'Microsoft lists dates only for first-party preloads.',
    );
    const result = checkStructuralTells(body);
    expect(result.boilerplateHeaders).toEqual([]);
  });
});

describe('checkStructuralTells — repeated paragraph prefixes', () => {
  it('flags the same 4-word prefix starting 3+ paragraphs', () => {
    const body = para(
      'Who it is for: casual players waiting on the date.',
      'Who it is for: competitive crews planning launch night.',
      'Who it is for: parents scheduling download time.',
      'The store stamps are the best evidence.',
    );
    const result = checkStructuralTells(body);
    expect(result.repeatedPrefixes).toContain('who it is for');
    expect(result.passed).toBe(false);
    expect(buildStructuralTellsWarning(result)).toContain('prefix');
  });

  it('does NOT flag ordinary prose that shares only common function words', () => {
    const body = para(
      'The store listing shows the date.',
      'The UK listing shows the hour.',
      'The Xbox listing shows nothing.',
    );
    // Prefix is "the store listing shows" / "the uk listing shows" /
    // "the xbox listing shows" — all distinct, so nothing repeats 3x.
    const result = checkStructuralTells(body);
    expect(result.repeatedPrefixes).toEqual([]);
  });
});

describe('buildStructuralTellsWarning', () => {
  it('returns null when everything passes', () => {
    const body = para(
      'PlayStation Store listings show a 05:00 UTC unlock on November 19.',
      'That maps to midnight Eastern and 9 p.m. Pacific.',
      'Pre-load opens on November 12, confirmed by the publisher.',
    );
    expect(buildStructuralTellsWarning(checkStructuralTells(body))).toBeNull();
  });

  it('combines multiple findings in one warning', () => {
    const body = para(
      'Rockstar announced the date in June.',
      'Notably, the US store lists one timestamp.',
      'Importantly, pre-load opens on November 12.',
      'Of course, the UK time is still unconfirmed.',
      'Ultimately, it comes down to when you can play.',
    );
    const warning = buildStructuralTellsWarning(checkStructuralTells(body));
    expect(warning).not.toBeNull();
    expect(warning).toContain('rhetorical-pivot');
    expect(warning).toContain('closer formula');
  });
});
