import {
  VERBATIM_SPAN_MIN_WORDS,
  buildPlagiarismFeedback,
  checkPlagiarism,
  findVerbatimSpans,
} from './plagiarism-check';

const EVIDENCE = [
  {
    url: 'https://example.com/study',
    content:
      'The trial ran for fourteen months across three sites. Researchers tracked 267 participants ' +
      'and recorded twelve adverse events, most of them minor. The methodology was validated by an ' +
      'independent panel before publication of the interim findings in March.',
  },
  {
    url: 'https://other.org/report',
    content:
      'A completely different passage about housing markets and interest rate policy that shares ' +
      'no wording with anything the draft should contain under normal circumstances.',
  },
];

describe('findVerbatimSpans', () => {
  it('flags an exact 8+ word copy from a source', () => {
    const draft = `Some original framing. The trial ran for fourteen months across three sites with extra tail words. More original text.`;
    const spans = findVerbatimSpans(draft, EVIDENCE);
    expect(spans).toHaveLength(1);
    expect(spans[0].sourceUrl).toBe('https://example.com/study');
    expect(spans[0].wordCount).toBe(9);
    expect(spans[0].text).toBe('the trial ran for fourteen months across three sites');
  });

  it('extends the span to the maximal verbatim run', () => {
    const draft = `Lead in. The trial ran for fourteen months across three sites. Researchers tracked 267 participants and recorded twelve adverse events, most of them minor before the end. Tail.`;
    const spans = findVerbatimSpans(draft, EVIDENCE);
    expect(spans).toHaveLength(1);
    // Verbatim run covers the full shared passage.
    expect(spans[0].wordCount).toBeGreaterThan(20);
    expect(spans[0].text).toContain('researchers tracked 267 participants');
  });

  it('does NOT flag a genuine paraphrase of the same facts', () => {
    const draft =
      'Over the course of fourteen months, investigators followed participants at three locations, ' +
      'logging a dozen mostly mild adverse events along the way.';
    expect(findVerbatimSpans(draft, EVIDENCE)).toHaveLength(0);
  });

  it('ignores overlap shorter than VERBATIM_SPAN_MIN_WORDS (stock phrases)', () => {
    const draft = `Everything else is original. Validated by an independent panel. And the rest is fresh.`;
    expect(findVerbatimSpans(draft, EVIDENCE)).toHaveLength(0);
  });

  it('exempts a verbatim run fully inside quotation marks (quoted attribution)', () => {
    const draft =
      'Rockstar said, "the trial ran for fourteen months across three sites," in its announcement. ' +
      'Everything around the quote is original framing by the writer.';
    expect(findVerbatimSpans(draft, EVIDENCE)).toHaveLength(0);
  });

  it('exempts curly-quoted passages too', () => {
    const draft =
      'The statement read, \u201cthe trial ran for fourteen months across three sites\u201d and nothing more. ' +
      'Original framing surrounds the quoted material entirely.';
    expect(findVerbatimSpans(draft, EVIDENCE)).toHaveLength(0);
  });

  it('still flags a verbatim run that merely sits NEAR quotes but outside them', () => {
    const draft =
      'The report was clear: the trial ran for fourteen months across three sites, researchers said. ' +
      '"That is all we can say at this time," the spokesperson added. Surrounding prose is original.';
    const spans = findVerbatimSpans(draft, EVIDENCE);
    expect(spans.length).toBeGreaterThan(0);
  });

  it('still flags an over-length quote (quoting is not a loophole for long copies)', () => {
    // 30+ words quoted verbatim — at/over QUOTED_SPAN_MAX_WORDS, so the
    // exemption must not apply.
    const longQuote =
      'The trial ran for fourteen months across three sites. Researchers tracked 267 participants ' +
      'and recorded twelve adverse events, most of them minor. The methodology was validated by an ' +
      'independent panel before publication';
    const draft = `The statement read, "${longQuote}" and then the call ended.`;
    expect(findVerbatimSpans(draft, EVIDENCE).length).toBeGreaterThan(0);
  });

  it('is case- and punctuation-insensitive', () => {
    const draft = 'THE TRIAL ran — for fourteen months, across three sites!!';
    const spans = findVerbatimSpans(draft, EVIDENCE);
    expect(spans).toHaveLength(1);
  });

  it('reports each distinct copied passage once, even if it appears in several sources', () => {
    const dup = [{ url: 'https://mirror.example/x', content: EVIDENCE[0].content }];
    const draft = 'Intro. The trial ran for fourteen months across three sites. Outro.';
    const spans = findVerbatimSpans(draft, [...EVIDENCE, ...dup]);
    expect(spans).toHaveLength(1);
  });

  it('flags multiple distinct passages independently', () => {
    const draft =
      'One: the trial ran for fourteen months across three sites. Two: a completely different ' +
      'passage about housing markets and interest rate policy that shares no wording. Three: tail.';
    const spans = findVerbatimSpans(draft, EVIDENCE);
    expect(spans.length).toBe(2);
  });

  it('does NOT stitch non-contiguous source fragments into one verbatim span', () => {
    // Sentinel review regression. The source contains the run "the trial
    // ran fourteen months with strong results today" followed (after
    // unrelated words) by the OVERLAPPING run "trial ran fourteen months
    // with strong results today researchers tracked 267 participants ...".
    // The draft splices the first run's "the" onto the second run — a
    // 24-word sentence that appears NOWHERE in the source. A position-blind
    // membership check stitches every adjacent draft window (each 8-word
    // piece exists somewhere in the source) into one long false "verbatim"
    // span; the reported spans must each be contiguous in a single source
    // run, never the splice.
    const stitchedEvidence = [
      {
        url: 'https://example.com/study',
        content:
          'The trial ran fourteen months with strong results today. ' +
          'Court records show the findings were widely contested. ' +
          'Separately, trial ran fourteen months with strong results today researchers tracked ' +
          '267 participants over the full study period and beyond what analysts had expected.',
      },
    ];
    const draft =
      'The trial ran fourteen months with strong results today researchers tracked ' +
      '267 participants over the full study period and beyond what analysts had expected';
    const spans = findVerbatimSpans(draft, stitchedEvidence);
    // The position-blind algorithm reports ONE 24-word stitched span here;
    // the contiguous-aware one reports the two runs it is actually made of.
    expect(spans).toHaveLength(2);
    expect(spans.map((s) => s.wordCount).sort((a, b) => a - b)).toEqual([9, 15]);
    // Each reported span is verbatim-contiguous in the source: the first
    // ends at "today", the second starts at "researchers" — no single span
    // bridges the splice.
    expect(spans.find((s) => s.wordCount === 9)!.text).toBe(
      'the trial ran fourteen months with strong results today',
    );
    expect(spans.find((s) => s.wordCount === 15)!.text).toBe(
      'researchers tracked 267 participants over the full study period and beyond what analysts had expected',
    );
  });

  it('reports the globally longest span when several sources match the same window', () => {
    // Sentinel round-2: the span picker used to lock onto the FIRST source
    // that yielded any span for a window. Source A holds only the opening
    // 9 words of the draft passage; source B holds the full 17-word run —
    // B's longer genuine span must win and be attributed to B.
    const longRun =
      'The trial ran for fourteen months across three sites with strong patient outcomes reported by the sponsor';
    const overlappingEvidence = [
      {
        url: 'https://a.example/short',
        content: 'The trial ran for fourteen months across three sites. ' +
          'Completely unrelated words follow the short snippet here.',
      },
      {
        url: 'https://b.example/full',
        content: longRun + ' and the committee published its conclusions in March.',
      },
    ];
    const draft = `Lead in. ${longRun}. Tail out.`;
    const spans = findVerbatimSpans(draft, overlappingEvidence);
    expect(spans).toHaveLength(1);
    expect(spans[0].sourceUrl).toBe('https://b.example/full');
    expect(spans[0].wordCount).toBe(17); // the full contiguous run in source B
  });

  it('returns nothing when the draft is shorter than the shingle window', () => {
    expect(findVerbatimSpans('too short', EVIDENCE)).toHaveLength(0);
  });

  it('returns nothing when there is no evidence', () => {
    const draft = 'The trial ran for fourteen months across three sites.';
    expect(findVerbatimSpans(draft, [])).toHaveLength(0);
  });

  it('returns nothing when evidence content is below the shingle window', () => {
    const draft = 'The trial ran for fourteen months across three sites.';
    expect(findVerbatimSpans(draft, [{ url: 'https://x.test', content: 'tiny snippet' }])).toHaveLength(0);
  });
});

describe('checkPlagiarism', () => {
  it('passes a clean draft', () => {
    const verdict = checkPlagiarism('Entirely original prose with no borrowed wording at all.', EVIDENCE);
    expect(verdict.passed).toBe(true);
    expect(verdict.spans).toHaveLength(0);
    expect(verdict.maxSpanWords).toBe(0);
  });

  it('fails a draft with one verbatim passage and reports the longest span', () => {
    const draft =
      'Original opening. The trial ran for fourteen months across three sites. Researchers tracked ' +
      '267 participants and recorded twelve adverse events. Original close.';
    const verdict = checkPlagiarism(draft, EVIDENCE);
    expect(verdict.passed).toBe(false);
    expect(verdict.maxSpanWords).toBeGreaterThan(10);
  });

  it('exposes the shingle size as the contract for the gate', () => {
    expect(VERBATIM_SPAN_MIN_WORDS).toBe(8);
  });
});

describe('buildPlagiarismFeedback', () => {
  it('names the source, the span length, and an excerpt of the copied text', () => {
    const verdict = checkPlagiarism(
      'Intro. The trial ran for fourteen months across three sites. Outro.',
      EVIDENCE,
    );
    const feedback = buildPlagiarismFeedback(verdict.spans);
    expect(feedback).toContain('PLAGIARISM');
    expect(feedback).toContain('https://example.com/study');
    expect(feedback).toMatch(/9-word span/);
    expect(feedback).toContain('the trial ran for fourteen months');
    expect(feedback).toContain('restructure');
  });

  it('summarizes when there are more than 5 spans', () => {
    const spans = Array.from({ length: 7 }, (_, i) => ({
      text: `copied passage number ${i} that is long enough to be worth reporting to the model`,
      sourceUrl: 'https://example.com/s',
      wordCount: 10,
    }));
    const feedback = buildPlagiarismFeedback(spans);
    expect(feedback).toContain('2 more flagged span');
  });
});
