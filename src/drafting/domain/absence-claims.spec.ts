import {
  buildAbsenceClaimFeedback,
  buildAbsenceContradictionPrompt,
  findAbsenceClaims,
  parseAbsenceContradictions,
} from './absence-claims';

describe('findAbsenceClaims (absence-claim sweep nomination)', () => {
  it('catches "no confirmed release date" (the iOS 27.2 live failure)', () => {
    const claims = findAbsenceClaims('Apple has not confirmed a release date for the update. It ships new features.');
    expect(claims.map((c) => c.sentence)).toContain('Apple has not confirmed a release date for the update.');
    expect(claims[0].kind).toBe('no-date-or-release');
  });

  it('catches "could not be verified"', () => {
    const claims = findAbsenceClaims('No beta could be verified at the time of writing. Other text follows.');
    expect(claims).toHaveLength(1);
    expect(claims[0].kind).toBe('unverified');
  });

  it('catches "no features to report"', () => {
    const claims = findAbsenceClaims('There are no features to report in this release. The rest of the article.');
    expect(claims).toHaveLength(1);
    expect(claims[0].kind).toBe('no-information');
  });

  it('catches speculative "usually land in December" timelines', () => {
    const claims = findAbsenceClaims('Point releases usually land in December, based on past years. More text here.');
    expect(claims).toHaveLength(1);
    expect(claims[0].kind).toBe('speculative-timeline');
  });

  it('does NOT match ordinary positive factual sentences', () => {
    const body =
      'Apple released iOS 27.2 on 26 October 2026. The update includes Siri improvements and five new languages.';
    expect(findAbsenceClaims(body)).toEqual([]);
  });

  it('dedupes repeated absence sentences and caps the nomination list', () => {
    const repeated = 'There is no confirmed release date. '.repeat(15);
    const claims = findAbsenceClaims(repeated + 'It also has not been released yet.');
    expect(claims.length).toBeLessThanOrEqual(10);
    const sentences = claims.map((c) => c.sentence.toLowerCase());
    expect(new Set(sentences).size).toBe(sentences.length);
  });
});

describe('buildAbsenceContradictionPrompt', () => {
  it('lists every claim and the evidence, and demands JSON only', () => {
    const prompt = buildAbsenceContradictionPrompt(
      [
        { sentence: 'There is no confirmed release date.', kind: 'no-date-or-release' },
        { sentence: 'No beta could be verified.', kind: 'unverified' },
      ],
      [{ url: 'https://example.com/ios', content: 'Apple seeded iOS 27.2 beta 2 on 21 September.' }],
    );
    expect(prompt).toContain('There is no confirmed release date.');
    expect(prompt).toContain('No beta could be verified.');
    expect(prompt).toContain('https://example.com/ios');
    expect(prompt).toContain('"contradictions"');
  });
});

describe('parseAbsenceContradictions', () => {
  it('parses a clean JSON reply', () => {
    const parsed = parseAbsenceContradictions(
      '{"contradictions":[{"claim":"There is no confirmed release date.","quote":"iOS 27.2 releases on 26 October","url":"https://example.com"}]}',
    );
    expect(parsed).toEqual([
      { claim: 'There is no confirmed release date.', quote: 'iOS 27.2 releases on 26 October', url: 'https://example.com' },
    ]);
  });

  it('tolerates a fenced reply with a preamble', () => {
    const parsed = parseAbsenceContradictions('Here is the audit:\n```json\n{"contradictions":[]}\n```');
    expect(parsed).toEqual([]);
  });

  it('drops entries missing a quote or claim and rejects non-JSON replies', () => {
    expect(
      parseAbsenceContradictions('{"contradictions":[{"claim":"x","url":"u"},{"quote":"q","url":"u"},{"claim":"","quote":"q","url":"u"}]}'),
    ).toEqual([]);
    expect(parseAbsenceContradictions('not json at all')).toEqual([]);
    expect(parseAbsenceContradictions('{"other":[]}')).toEqual([]);
  });
});

describe('buildAbsenceClaimFeedback', () => {
  it('returns empty string for no contradictions', () => {
    expect(buildAbsenceClaimFeedback([])).toBe('');
  });

  it('quotes each contradiction with its source URL', () => {
    const feedback = buildAbsenceClaimFeedback([
      { claim: 'There is no confirmed release date.', quote: 'iOS 27.2 shipped 26 October', url: 'https://9to5mac.com/x' },
    ]);
    expect(feedback).toContain('ABSENCE CLAIMS CONTRADICTED');
    expect(feedback).toContain('There is no confirmed release date.');
    expect(feedback).toContain('iOS 27.2 shipped 26 October');
    expect(feedback).toContain('https://9to5mac.com/x');
  });
});
