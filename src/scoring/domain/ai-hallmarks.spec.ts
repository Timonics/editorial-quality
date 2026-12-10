/**
 * Specs for the batch-B4 AI-hallmark detector: banned phrases + HARD
 * mirror constructions count as hits; SOFT mirror (comma-splice / dash
 * boundary) is detected separately and NEVER counted as a hit; feedback
 * strings quote spans + rule names and carry no em-dashes (house rule).
 */
import {
  findAiHallmarkHits,
  findSoftMirrorHits,
  buildAiHallmarkFeedback,
  buildSoftMirrorWarning,
} from './ai-hallmarks';

describe('findAiHallmarkHits', () => {
  it('detects a banned phrase inside a body sentence, with the phrase and the span', () => {
    const hits = findAiHallmarkHits(
      'The report landed on Tuesday. The bottom line is that prices fell across every region tracked.',
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].rule).toBe('banned-phrase');
    expect(hits[0].detail).toBe('the bottom line');
    expect(hits[0].span).toContain('The bottom line is that prices fell');
  });

  it('detects banned phrases through curly apostrophes and markdown emphasis', () => {
    // U+2019 curly apostrophe + ** emphasis: without
    // normalizeForCadenceMatching both would silently miss.
    const hits = findAiHallmarkHits('It\u2019s important to note that **prices** fell in March, per the filing.');
    expect(hits.some((h) => h.rule === 'banned-phrase' && h.detail === "it's important to note that")).toBe(true);
  });

  it('detects the hard "X is not Y. It is Z." mirror construction', () => {
    const hits = findAiHallmarkHits(
      'Markets opened flat. This is not a policy failure. It is a market correction. Trading volume stayed thin.',
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].rule).toBe('mirror-construction');
    expect(hits[0].span).toContain('This is not a policy failure. It is a market correction.');
  });

  it('does NOT count the soft mirror (comma-splice boundary) as a hit', () => {
    // Reviewer-confirmed legitimate hedging shape — drafting-prompts.ts's
    // HARD vs SOFT contract says consumers must not hard-fail these.
    const hits = findAiHallmarkHits(
      "The question isn't East versus West, it's whether you're up at midnight on a Wednesday.",
    );
    expect(hits).toEqual([]);
  });

  it('does NOT count the soft mirror (dash boundary) as a hit', () => {
    const hits = findAiHallmarkHits(
      'The silence is not necessarily a sign of a delay \u2014 but it does mean the answer is not final.',
    );
    expect(hits.filter((h) => h.rule === 'mirror-construction')).toEqual([]);
  });

  it('counts one hit per phrase occurrence across different sentences', () => {
    const body =
      'The bottom line is simple. Prices fell in March, and the bottom line stayed the same.';
    const hits = findAiHallmarkHits(body);
    expect(hits.filter((h) => h.rule === 'banned-phrase')).toHaveLength(2);
  });

  it('returns an empty list for clean prose', () => {
    const hits = findAiHallmarkHits(
      'On March 3, 2026, the FDA approved the first at-home genetic test. The decision ended a long regulatory saga.',
    );
    expect(hits).toEqual([]);
  });
});

describe('findSoftMirrorHits', () => {
  it('detects comma-splice and dash-boundary mirrors as soft hits only', () => {
    const body =
      "The question isn't East versus West, it's whether you're up at midnight. " +
      'The silence is not a delay \u2014 but it does mean the answer is not final.';
    const soft = findSoftMirrorHits(body);
    expect(soft.length).toBe(2);
    expect(soft.every((h) => h.rule === 'mirror-construction-soft')).toBe(true);
  });
});

describe('buildAiHallmarkFeedback', () => {
  it('quotes spans with rule names and produces no em-dashes, even when the span contains them', () => {
    const hits = findAiHallmarkHits(
      'The report landed late. The bottom line \u2014 the report says \u2014 is that prices fell.',
    );
    expect(hits.length).toBeGreaterThan(0);
    const feedback = buildAiHallmarkFeedback(hits)!;
    expect(feedback).toContain('AI HALLMARKS');
    expect(feedback).toContain('banned-phrase: the bottom line');
    expect(feedback).toContain('prices fell');
    // House rule: no em-dashes in model-facing strings.
    expect(feedback).not.toContain('\u2014');
    expect(feedback).not.toContain('\u2013');
  });

  it('returns null when there are no hits', () => {
    expect(buildAiHallmarkFeedback([])).toBeNull();
  });

  it('caps the quoted hits at five', () => {
    const sentences = Array.from(
      { length: 8 },
      (_, i) => `Paragraph ${i} opens with filler. The bottom line is point ${i}.`,
    );
    const feedback = buildAiHallmarkFeedback(findAiHallmarkHits(sentences.join(' ')))!;
    expect(feedback).toContain('3 more flagged hit(s)');
    expect(feedback.match(/- \[banned-phrase/g)).toHaveLength(5);
  });
});

describe('buildSoftMirrorWarning', () => {
  it('renders a warning-only message with no em-dashes', () => {
    const warning = buildSoftMirrorWarning(
      findSoftMirrorHits('The silence is not a delay \u2014 but it does mean the answer is not final.'),
    )!;
    expect(warning).toContain('warning only');
    expect(warning).not.toContain('\u2014');
  });

  it('returns null with no soft hits', () => {
    expect(buildSoftMirrorWarning([])).toBeNull();
  });
});
