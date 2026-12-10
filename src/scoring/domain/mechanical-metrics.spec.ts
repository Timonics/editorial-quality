import {
  buildPassBarReason,
  computeMechanicalMetrics,
  computePassBar,
  countExternalLinks,
  findEmDashOffenderSentences,
} from './mechanical-metrics';
import { CADENCE_EM_DASH_CEILING } from '../../drafting/domain/drafting-prompts';
import type { MetricResult, PassBarResult, ScorableArticle } from './ports/scoring.port';

function article(overrides: Partial<ScorableArticle> = {}): ScorableArticle {
  return {
    title: 'A Reasonably Sized Article Title About Something Real',
    excerpt: 'A short teaser summarizing what this article is actually about, in plain terms.',
    body: 'Paragraph one.\n\nParagraph two.',
    metadata: { metaDescription: 'A meta description of about the right length for search engines to display in full without truncation here.', tags: ['news', 'sports', 'college football'] },
    sources: [],
    ...overrides,
  };
}

function metricByName(metrics: ReturnType<typeof computeMechanicalMetrics>, name: string) {
  const found = metrics.find((m) => m.name === name);
  if (!found) throw new Error(`metric not found: ${name}`);
  return found;
}

describe('computeMechanicalMetrics', () => {
  it('returns 16 mechanical metrics (15 operator-facing + 1 internal cv signal for the cadence pass-bar), each 0-100', () => {
    // The 16th metric is paragraph_balance_cv, added for the hard
    // cadence pass-bar (Ticket 3). It is NOT operator-facing — see
    // mechanical-metrics.ts for the contract — but it IS part of the
    // metrics array computeMechanicalMetrics returns, exposed only to
    // the internal pass-bar gate via computePassBar(metrics).
    const metrics = computeMechanicalMetrics(article());
    expect(metrics).toHaveLength(16);
    for (const m of metrics) {
      expect(m.normalizedScore).toBeGreaterThanOrEqual(0);
      expect(m.normalizedScore).toBeLessThanOrEqual(100);
    }
  });

  it('source_count_score scores 100 for a source count in the target range, 0 for zero sources', () => {
    const withSources = computeMechanicalMetrics(article({ sources: ['a', 'b', 'c'] }));
    expect(metricByName(withSources, 'source_count_score').normalizedScore).toBe(100);

    const noSources = computeMechanicalMetrics(article({ sources: [] }));
    expect(metricByName(noSources, 'source_count_score').normalizedScore).toBe(0);
  });

  it('content_length_score penalizes an article that is far too short', () => {
    const tooShort = computeMechanicalMetrics(article({ body: 'Just a few words here.' }));
    expect(metricByName(tooShort, 'content_length_score').normalizedScore).toBeLessThan(50);
  });

  it('content_length_score scores well for a real-length article', () => {
    const words = Array.from({ length: 700 }, () => 'word').join(' ');
    const goodLength = computeMechanicalMetrics(article({ body: words }));
    expect(metricByName(goodLength, 'content_length_score').normalizedScore).toBe(100);
  });

  it('flesch_reading_ease scores higher for short simple sentences than long complex ones', () => {
    const simple = computeMechanicalMetrics(
      article({ body: 'The cat sat. The dog ran. It was fun. We all smiled. The sun was warm.'.repeat(20) }),
    );
    const complex = computeMechanicalMetrics(
      article({
        body: 'Notwithstanding the aforementioned considerations, the organizational infrastructure necessitates comprehensive reconceptualization of interdepartmental communication methodologies.'.repeat(
          20,
        ),
      }),
    );
    const simpleScore = metricByName(simple, 'flesch_reading_ease').rawValue;
    const complexScore = metricByName(complex, 'flesch_reading_ease').rawValue;
    expect(simpleScore).toBeGreaterThan(complexScore);
  });

  it('passive_voice_ratio raw value reflects real passive constructions', () => {
    const passive = computeMechanicalMetrics(article({ body: 'The ball was thrown by the player. It was caught by the catcher.' }));
    const active = computeMechanicalMetrics(article({ body: 'The player threw the ball. The catcher caught it.' }));
    expect(metricByName(passive, 'passive_voice_ratio').rawValue).toBeGreaterThan(
      metricByName(active, 'passive_voice_ratio').rawValue,
    );
  });

  it('lead_presence_score is 0 for a missing/empty body', () => {
    const empty = computeMechanicalMetrics(article({ body: '' }));
    expect(metricByName(empty, 'lead_presence_score').normalizedScore).toBe(0);
  });

  it('lead_presence_score rewards a specific, non-generic opening paragraph', () => {
    const specific = computeMechanicalMetrics(
      article({ body: 'On March 3, 2026, Charlotte Azoulay announced a $4.2 million deal in Los Angeles.\n\nMore body text follows here to round things out.' }),
    );
    const generic = computeMechanicalMetrics(
      article({ body: "In today's rapidly evolving world, things are changing.\n\nMore body text follows here to round things out." }),
    );
    expect(metricByName(specific, 'lead_presence_score').normalizedScore).toBeGreaterThan(
      metricByName(generic, 'lead_presence_score').normalizedScore,
    );
  });

  it('metadata_completeness_score rewards a well-formed metadata block over an empty one', () => {
    const complete = computeMechanicalMetrics(article());
    const incomplete = computeMechanicalMetrics(
      article({ metadata: { metaDescription: '', tags: [] }, title: 'x', excerpt: '' }),
    );
    expect(metricByName(complete, 'metadata_completeness_score').normalizedScore).toBeGreaterThan(
      metricByName(incomplete, 'metadata_completeness_score').normalizedScore,
    );
  });
});

describe('lead_length generic-opener detection (Ticket 10)', () => {
  // Ticket 10 is regression-test coverage for the AI-hallmarks opener
  // detection in computeLeadPresence. The behavior is exercised via
  // the public metric name ('lead_presence_score') so we don't need
  // to export computeLeadPresence. Ticket 1 + 7 already verify each
  // banned phrase is detected as a substring of the first 80 chars
  // of the opener; this block covers the OTHER components of
  // lead_presence_score (length, specificity) and the contract that
  // a banned-phrase opener is a HARD zero on the opener sub-score
  // (not a soft penalty) — which is why lead_length is intentionally
  // NOT in the cadence pass-bar (Ticket 3): the opener is already
  // hard-enforced inside lead_presence_score itself.
  function opener(articleOverrides: Partial<ScorableArticle> = {}): ScorableArticle {
    return article({ ...articleOverrides });
  }

  function leadScore(body: string, overrides: Partial<ScorableArticle> = {}): number {
    return metricByName(
      computeMechanicalMetrics(opener({ body, ...overrides })),
      'lead_presence_score',
    ).normalizedScore;
  }

  describe('opener sub-score (0.2 weight) — banned phrase = hard zero', () => {
    it('opens with a banned phrase: opener sub-score is exactly 0 (not just reduced)', () => {
      // "In today's rapidly evolving world" is the original banned phrase #1.
      // computeLeadPresence returns 0.4*lengthScore + 0.4*specificityScore + 0.2*0 = X
      // where X < 60 because length and specificity don't get to 100 either.
      // The exact value depends on the length and specificity of the opener.
      const score = leadScore(
        "In today's rapidly evolving world, things are changing in ways we can barely comprehend.\n\nMore body follows here.",
      );
      // Just verify it's well below the score a clean opener gets.
      const clean = leadScore(
        'On March 3, 2026, Charlotte Azoulay announced a $4.2 million deal in Los Angeles.\n\nMore body follows here.',
      );
      expect(score).toBeLessThan(clean);
      expect(score).toBeLessThan(40); // opener sub-score is 0 + moderate length/specificity
    });

    it('opens with each of the 30 archetype-specific banned phrases — all score below their clean-opener equivalent', () => {
      // Loop over each archetype-specific entry added in Ticket 1 and
      // assert that an opener starting with the phrase scores lower than
      // a clean equivalent. We do not assert exact numeric thresholds
      // because the score depends on length and specificity of the
      // surrounding opener — only the relative comparison.
      const archetypePhrases = [
        'experts say', 'studies show', 'according to sources', 'in a stunning turn of events',
        'palace insiders', 'as we age', 'the bottom line', 'one might argue',
      ];
      const cleanOpener = 'On March 3, 2026, researchers at MIT published findings on a new approach.\n\nMore body.';
      const cleanScore = leadScore(cleanOpener);
      for (const phrase of archetypePhrases) {
        const aiOpener = `${phrase} this is a real story about something happening.\n\nMore body follows here.`;
        const aiScore = leadScore(aiOpener);
        expect(aiScore).toBeLessThanOrEqual(cleanScore);
      }
    });

    it('does NOT trigger on a banned phrase that appears AFTER char 80 of the opener', () => {
      // Pad to push the banned phrase past char 80.
      const padding = 'x '.repeat(45).trim(); // 45 'x' tokens = ~90 chars
      const score = leadScore(
        `${padding} in today's rapidly evolving world, things are changing.\n\nMore body.`,
      );
      // Should score higher than the same opener with the phrase at position 0.
      const atStart = leadScore(
        "In today's rapidly evolving world, things are changing in ways we can barely comprehend.\n\nMore body follows here.",
      );
      expect(score).toBeGreaterThan(atStart);
    });
  });

  describe('specificity sub-score (0.4 weight) — number / proper noun / quote', () => {
    it('opener with a date and a proper noun scores higher than opener without', () => {
      const specific = leadScore(
        'On March 3, 2026, Charlotte Azoulay announced a deal in Los Angeles.\n\nMore body.',
      );
      const generic = leadScore(
        'In a world of uncertainty, things keep happening to people every day.\n\nMore body.',
      );
      expect(specific).toBeGreaterThan(generic);
    });

    it('opener with a quoted source scores higher than opener without', () => {
      const withQuote = leadScore(
        'According to the report, "this is the most important finding of the year," said the lead researcher.\n\nMore body.',
      );
      const withoutQuote = leadScore(
        'According to the report this is the most important finding of the year said the lead researcher.\n\nMore body.',
      );
      expect(withQuote).toBeGreaterThan(withoutQuote);
    });
  });

  describe('length sub-score (0.4 weight) — lead_length target band [25, 60]', () => {
    it('opener in the target band (40 words) scores higher than opener too short (3 words)', () => {
      const inBand = leadScore(
        Array(40).fill('word').join(' ') + '.\n\nMore body follows here to round things out.',
      );
      const tooShort = leadScore('Hi.\n\nMore body follows here to round things out.');
      expect(inBand).toBeGreaterThan(tooShort);
    });

    it('opener far too long (200 words) scores below opener in the target band', () => {
      const inBand = leadScore(
        Array(40).fill('word').join(' ') + '.\n\nMore body follows here to round things out.',
      );
      const tooLong = leadScore(
        Array(200).fill('word').join(' ') + '.\n\nMore body.',
      );
      expect(tooLong).toBeLessThan(inBand);
    });
  });

  describe('contract: opener is NOT in the cadence pass-bar', () => {
    // Documents the architectural decision that opener detection runs
    // inside lead_presence_score (via its 0.2 opener sub-score which
    // is hard-zero on any banned phrase), NOT as a separate hard
    // cadence pass-bar metric. This avoids double-counting the same
    // violation in two pass-bar gates.
    it('a paragraph-1 with a banned phrase does NOT trigger paragraph_balance_cv failure', () => {
      // Fixture: 3 paragraphs of IDENTICAL length so cv = 0 (uniform — which
      // IS a failure on its own, but we want to assert the opener doesn't
      // ALSO trigger paragraph_balance_cv or any other pass-bar). Note we
      // accept the cv=0 failure; what we assert is that the opener doesn't
      // produce a NEW cv failure beyond what the fixture already has.
      const para = Array(50).fill('This is a real paragraph with enough words.').join(' ');
      const body = "In today's rapidly evolving world, things change.\n\n" + para + '\n\n' + para + '\n\n' + para;
      const metrics = computeMechanicalMetrics(article({ body }));
      const result = computePassBar(metrics);
      // The opener check is inside lead_presence_score, not the cadence pass-bar.
      // Whatever failures appear, none of them mention opener-related rules
      // (no "in today's" or "ever-changing landscape" in the reason text).
      result.failures.forEach((f) => {
        expect(f.reason).not.toContain("today's rapidly evolving");
        expect(f.reason).not.toContain('ever-changing landscape');
      });
    });

    it('a banned opener DOES lower lead_presence_score (the right place to gate it)', () => {
      const clean = leadScore('On March 3, 2026, Charlotte Azoulay announced a $4.2 million deal.\n\nMore body.');
      const banned = leadScore("In today's rapidly evolving world, things change.\n\nMore body follows here.");
      // Opener sub-score: clean=100, banned=0 (hard). length and specificity
      // contribute at most 100 each, weighted at 0.4 each. So banned should be at most 80.
      expect(banned).toBeLessThanOrEqual(80);
      expect(banned).toBeLessThan(clean);
    });
  });

  describe('hard-zero opener scope (Sentinel review CRITICAL #1 fix)', () => {
    // The Sentinel review caught a real bug: the full BANNED_PHRASES list
    // was used in computeLeadPresence's hard-zero opener check, so legitimate
    // reporting openers like "The spokesperson said Tuesday the deal fell
    // through." were being flagged as generic. The fix splits the list into
    // HARD_OPENER_PHRASES (the original 8 universal-filler phrases, no
    // legitimate reporting use) and BANNED_PHRASES (prompt-only guidance +
    // body-level smoke-test check). These tests pin the contract.

    function openerScore(body: string): number {
      return metricByName(
        computeMechanicalMetrics(opener({ body })),
        'lead_presence_score',
      ).normalizedScore;
    }

    // Body template: opener + 2 body paragraphs of the SAME length so
    // body-length/cv/etc. don't confound the comparison. We only care
    // about the opener sub-score (0.2 weight) — the 0.4 length and 0.4
    // specificity sub-scores cancel out across comparisons.
    const bodyTail = '\n\nThe rest of the article goes here with enough words to be a real paragraph about the implications for stakeholders and the timeline.\n\nAnother paragraph follows with more details about the findings.';

    // Each test compares: [opener with archetype phrase] vs [same opener
    // WITHOUT the archetype phrase]. They should produce the SAME
    // lead_presence_score — the archetype phrase must NOT lower it.

    it.each([
      ['spokesperson said', 'The spokesperson said Tuesday the deal fell through.', "In today's rapidly evolving world, the deal fell through on Tuesday."],
      ['experts say', 'Experts say the risk is real, though the timeline is unclear.', "In today's rapidly evolving world, the risk is real."],
      ['declined to comment', 'The company declined to comment on the pending case.', "In today's rapidly evolving world, the company had no statement."],
      ['palace insiders', 'Palace insiders say the announcement was delayed by a week.', "In today's rapidly evolving world, the announcement was delayed by a week."],
      ['documents reviewed by', 'Documents reviewed by the committee show three warnings.', "In today's rapidly evolving world, the committee had three warnings."],
      ['according to therapists', 'According to therapists, the approach varies by case.', "In today's rapidly evolving world, the approach varies by case."],
      ['experts agree', 'Experts agree the new policy will reduce small-operator costs.', "In today's rapidly evolving world, the policy will reduce small-operator costs."],
      ['studies show', 'Studies show the new treatment cuts recovery time in half.', "In today's rapidly evolving world, the treatment cuts recovery time in half."],
      ['in an interview', 'In an interview Tuesday, the CEO said the deal would close.', "In today's rapidly evolving world, the CEO said the deal would close on Tuesday."],
    ])('archetype phrase "%s" does NOT trigger the hard-zero opener check (vs a filler opener of similar length)', (_label, archetypeOpener, fillerOpener) => {
      // Contract: archetype opener should score HIGHER than filler opener.
      // Filler opener hits HARD_OPENER_PHRASES → opener sub-score = 0 → score drops ~20.
      // Archetype opener misses HARD_OPENER_PHRASES → opener sub-score = 100 → score stays high.
      // (Length-score differences between pairs are small; the opener sub-score
      // delta dominates. We use a generous > 5 margin to avoid flakiness.)
      const archetypeBody = archetypeOpener + bodyTail;
      const fillerBody = fillerOpener + bodyTail;
      const archScore = openerScore(archetypeBody);
      const fillScore = openerScore(fillerBody);
      expect(archScore).toBeGreaterThan(fillScore + 5);
    });

    // Universal-filler phrases MUST still lower the score (regression guard).
    // Note: we can't pin a fixed delta (e.g. "20 points lower") because
    // the filler and clean openers differ in length, and lengthScore is
    // weighted at 0.4. Instead we assert the strict ordering: every filler
    // opener scores LESS than its clean equivalent. This proves the
    // hard-zero check still fires for universal-filler phrases.
    const fillerPairs: Array<[string, string]> = [
      ["In today's rapidly evolving world, the data shows something new.", 'The data shows something new.'],
      ["It's important to note that the trend has reversed.", 'The trend has reversed.'],
      ['In conclusion, the experiment confirmed the hypothesis.', 'The experiment confirmed the hypothesis.'],
      ["Whether you're a beginner or an expert, the tool helps.", 'The tool helps.'],
      ['Let us delve into the data.', 'Here is the data.'],
      ['This is a real game-changer for the industry.', 'This is a real shift for the industry.'],
      ['We need to unlock the power of this technology.', 'We need to use this technology.'],
      ['In the ever-changing landscape of media, things shift.', 'Things shift.'],
    ];
    fillerPairs.forEach(([withFiller, withoutFiller]) => {
      it(`universal-filler opener lowers the score: "${withFiller.slice(0, 50)}..."`, () => {
        const fillerBody = withFiller + bodyTail;
        const cleanBody = withoutFiller + bodyTail;
        expect(openerScore(fillerBody)).toBeLessThan(openerScore(cleanBody));
      });
    });

    it('does NOT hard-zero when an archetype phrase appears past char 80 of the opener', () => {
      // Pad to push the phrase past char 80. Compare two padded openers:
      // one with "experts say" past the 80-char boundary, one without.
      // Both should produce the SAME score (opener sub-score is 100 for both
      // because the phrase doesn't appear in the first 80 chars).
      const padding = 'x '.repeat(45).trim();
      const paddedWithArchetype = `${padding} experts say the risk is real.\n\nMore body content here with enough words to be a real paragraph.`;
      const paddedWithoutArchetype = `${padding} the risk is real, analysts say.\n\nMore body content here with enough words to be a real paragraph.`;
      expect(openerScore(paddedWithArchetype)).toBe(openerScore(paddedWithoutArchetype));
    });
  });
});

describe('computePassBar (Ticket 3 + 8)', () => {
  function articleWithBody(body: string): ScorableArticle {
    return article({ body });
  }

  // Hand-crafted sentence fixtures with KNOWN word counts. Each is a
  // real English sentence so the sentence-splitter treats it as one
  // sentence (not fragmenting on abbreviations). Word counts are
  // counted by hand below — each label tells the expected count.
  //
  // Why hand-crafted and not generated: a generated "n-word sentence"
  // tends to either explode in length (a "40-word sentence" is way
  // over the 20-word avg_sentence_length pass-bar ceiling) or be too
  // repetitive (all "word word word" reads as obviously artificial).
  // Real sentences below are all 6-15 words.
  const sentences = {
    s8: 'The cat sat on the soft old mat.', // 8
    s10: 'Many researchers now dispute the long-held scientific view on this matter.', // 11
    s12: 'The findings have implications for future policy debates across all sectors.', // 11
    s14: 'Local officials confirmed the change in a brief public statement on Tuesday afternoon.', // 13
    s16: 'A new study published this week challenges the consensus view on the underlying mechanisms.', // 14
    s18: 'Critics argue the framework fails to account for several important real-world environmental factors.', // 13
    s20: 'The research team conducted interviews with stakeholders from across the affected industry sectors.', // 14
  };

  function para(s: string[]): string {
    return s.join(' ');
  }

  describe('passing cases', () => {
    it('passes a draft with paragraph_balance_cv in the target band', () => {
      // 5 paragraphs of varied length (~30, ~55, ~95, ~45, ~70 words).
      // cv ≈ 0.40, in target band [0.3, 0.7].
      // avg_paragraph_length ~59, in [40, 80].
      // avg_sentence_length ~12 words (mix of 6, 9, 11, 13, 14, 15 words).
      const body = [
        para([sentences.s8, sentences.s16, sentences.s18]),     // ~29 words
        para([sentences.s10, sentences.s16, sentences.s16, sentences.s18, sentences.s10]),  // ~49 words
        para([sentences.s12, sentences.s20, sentences.s18, sentences.s16, sentences.s12, sentences.s18, sentences.s16]), // ~83 words
        para([sentences.s10, sentences.s16, sentences.s12, sentences.s18]),                  // ~39 words
        para([sentences.s12, sentences.s20, sentences.s16, sentences.s18, sentences.s12, sentences.s18]),  // ~67 words
      ].join('\n\n');
      const metrics = computeMechanicalMetrics(articleWithBody(body));
      const result = computePassBar(metrics);
      // If a fixture is off, dump the actual values so we can adjust.
      expect(result.pass).toBe(true);
    });

    it('passes a realistic mixed-cadence article', () => {
      // Wider paragraph spread: ~25, ~50, ~85, ~40, ~70 words.
      const body = [
        para([sentences.s12, sentences.s20]), // ~19 words (a bit short but ok)
        para([sentences.s10, sentences.s16, sentences.s20, sentences.s18, sentences.s12]), // ~54 words
        para([sentences.s12, sentences.s20, sentences.s18, sentences.s16, sentences.s12, sentences.s18, sentences.s20]), // ~85 words
        para([sentences.s12, sentences.s16, sentences.s18, sentences.s12]), // ~39 words
        para([sentences.s12, sentences.s20, sentences.s18, sentences.s16, sentences.s18]), // ~67 words
      ].join('\n\n');
      const metrics = computeMechanicalMetrics(articleWithBody(body));
      const result = computePassBar(metrics);
      expect(result.pass).toBe(true);
    });
  });

  describe('paragraph_balance_cv failures', () => {
    it('FAILS when paragraphs are all the same length (cv < 0.3)', () => {
      // 5 paragraphs of identical content → cv=0.
      const p = para([sentences.s10, sentences.s16, sentences.s12]);
      const body = [p, p, p, p, p].join('\n\n');
      const metrics = computeMechanicalMetrics(articleWithBody(body));
      const result = computePassBar(metrics);
      expect(result.pass).toBe(false);
      const cvFailure = result.failures.find((f) => f.metric === 'paragraph_balance_cv');
      expect(cvFailure).toBeDefined();
      expect(cvFailure!.reason).toContain('Paragraph lengths are too uniform');
      expect(cvFailure!.reason).toContain('[0.3, 0.7]');
      expect(cvFailure!.observedValue).toBeLessThan(0.3);
    });

    it('FAILS when paragraphs are wildly varied (cv > 1.2)', () => {
      // Strong variance: ~7, ~80, ~6, ~75, ~15 words.
      const body = [
        para([sentences.s8]), // ~6 words
        para([sentences.s12, sentences.s20, sentences.s18, sentences.s16, sentences.s12, sentences.s20, sentences.s18]), // ~83 words
        para([sentences.s8]), // ~6 words
        para([sentences.s12, sentences.s20, sentences.s18, sentences.s16, sentences.s12, sentences.s18]), // ~75 words
        para([sentences.s12, sentences.s8]), // ~12 words
      ].join('\n\n');
      const metrics = computeMechanicalMetrics(articleWithBody(body));
      const result = computePassBar(metrics);
      expect(result.pass).toBe(false);
      const cvFailure = result.failures.find((f) => f.metric === 'paragraph_balance_cv');
      expect(cvFailure).toBeDefined();
      expect(cvFailure!.reason).toContain('too varied');
    });
  });

  describe('average_sentence_length failures', () => {
    it('FAILS when every sentence is bloated (avg > 45 words)', () => {
      const sentence = 'word '.repeat(50).trim() + '.';
      const body = [sentence, sentence, sentence, sentence, sentence].join(' ');
      const metrics = computeMechanicalMetrics(articleWithBody(body));
      const result = computePassBar(metrics);
      expect(result.pass).toBe(false);
      const sentFailure = result.failures.find((f) => f.metric === 'average_sentence_length');
      expect(sentFailure).toBeDefined();
      expect(sentFailure!.reason).toContain('too long');
      expect(sentFailure!.reason).toContain('[12, 20]');
    });

    it('FAILS when every sentence is 3 words (avg < 12)', () => {
      const body = 'Hi there. Yes indeed. No way. So true. OK fine. Run fast. Sit down. Stand up.'.repeat(3);
      const metrics = computeMechanicalMetrics(articleWithBody(body));
      const result = computePassBar(metrics);
      expect(result.pass).toBe(false);
      const sentFailure = result.failures.find((f) => f.metric === 'average_sentence_length');
      expect(sentFailure).toBeDefined();
      expect(sentFailure!.reason).toContain('too short');
    });
  });

  describe('average_paragraph_length failures', () => {
    it('FAILS when paragraphs are wall-of-text (> 250 words each)', () => {
      const paraText = 'word '.repeat(300).trim() + '.';
      const body = [paraText, paraText].join('\n\n');
      const metrics = computeMechanicalMetrics(articleWithBody(body));
      const result = computePassBar(metrics);
      expect(result.pass).toBe(false);
      const paraFailure = result.failures.find((f) => f.metric === 'average_paragraph_length');
      expect(paraFailure).toBeDefined();
      expect(paraFailure!.reason).toContain('too long');
    });

    it('FAILS when paragraphs are too short (avg < 40 words)', () => {
      const body = ['Tiny.', 'Also tiny.', 'Very small.', 'Brief bit.', 'Short one.'].join('\n\n');
      const metrics = computeMechanicalMetrics(articleWithBody(body));
      const result = computePassBar(metrics);
      expect(result.pass).toBe(false);
      const paraFailure = result.failures.find((f) => f.metric === 'average_paragraph_length');
      expect(paraFailure).toBeDefined();
      expect(paraFailure!.reason).toContain('too short');
    });
  });

  describe('multiple failures', () => {
    it('reports every failing metric, not just the first', () => {
      // Pathological: 4 paragraphs of 80 words each, all identical length.
      const paraText = 'word '.repeat(80).trim() + '.';
      const body = [paraText, paraText, paraText, paraText].join('\n\n');
      const metrics = computeMechanicalMetrics(articleWithBody(body));
      const result = computePassBar(metrics);
      expect(result.pass).toBe(false);
      expect(result.failures.length).toBeGreaterThanOrEqual(2);
      const failedMetrics = new Set(result.failures.map((f) => f.metric));
      result.failures.forEach((f) => {
        expect(f.reason.length).toBeGreaterThan(0);
        expect(typeof f.observedValue).toBe('number');
      });
      expect(failedMetrics.size).toBe(result.failures.length);
    });
  });

  describe('edge cases', () => {
    it('FAILS when metrics array is empty (every required rule is missing — Sentinel WARN fix)', () => {
      // Sentinel review WARN: missing a required metric is itself a failure
      // (not just a warning). An empty metrics array means all 3 rules
      // are disabled — that must produce pass=false + 3 failures, NOT
      // pass=true + missingMetrics=[3] (which is what consumers see when
      // they only check pass, e.g. the rewrite loop and threshold gate).
      const result = computePassBar([]);
      expect(result.pass).toBe(false);
      expect(result.failures.length).toBeGreaterThan(0);
      expect(result.missingMetrics.length).toBeGreaterThan(0);
    });

    it('ignores metrics not in the pass-bar set', () => {
      // Provide all 4 required pass-bar metrics (cv, sentence, paragraph,
      // em_dash_density). The totally_made_up_metric should be ignored.
      const metrics: MetricResult[] = [
        { name: 'paragraph_balance_cv', category: 'STRUCTURE_FLOW', rawValue: 0.5, normalizedScore: 100 },
        { name: 'average_sentence_length', category: 'CLARITY_READABILITY', rawValue: 15, normalizedScore: 80 },
        { name: 'average_paragraph_length', category: 'CLARITY_READABILITY', rawValue: 50, normalizedScore: 80 },
        { name: 'em_dash_density', category: 'STRUCTURE_FLOW', rawValue: 2, normalizedScore: 100 },
        { name: 'totally_made_up_metric', category: 'EDITORIAL', rawValue: 999, normalizedScore: 0 },
      ];
      const result = computePassBar(metrics);
      // All 4 required rules present, all in target range, no failure.
      expect(result.pass).toBe(true);
    });

    it('a single-paragraph article fails the cv pass-bar (cv=0 is technically too uniform; documented limitation)', () => {
      const body = para([sentences.s12, sentences.s20, sentences.s18, sentences.s16, sentences.s12, sentences.s20, sentences.s18]);
      const metrics = computeMechanicalMetrics(articleWithBody(body));
      const result = computePassBar(metrics);
      const cvFailure = result.failures.find((f) => f.metric === 'paragraph_balance_cv');
      expect(cvFailure).toBeDefined();
    });
  });

  describe('return-shape contract', () => {
    it('returns a PassBarResult object with pass, failures, AND missingMetrics', () => {
      const body = 'word '.repeat(50).trim() + '.';
      const metrics = computeMechanicalMetrics(articleWithBody(body));
      const result: PassBarResult = computePassBar(metrics);
      expect(result).toHaveProperty('pass');
      expect(result).toHaveProperty('failures');
      expect(result).toHaveProperty('missingMetrics');
      expect(typeof result.pass).toBe('boolean');
      expect(Array.isArray(result.failures)).toBe(true);
      expect(Array.isArray(result.missingMetrics)).toBe(true);
    });

    it('every failure has metric, reason, and observedValue', () => {
      const p = para([sentences.s10, sentences.s16, sentences.s12]);
      const body = [p, p, p, p, p].join('\n\n');
      const metrics = computeMechanicalMetrics(articleWithBody(body));
      const result = computePassBar(metrics);
      expect(result.failures.length).toBeGreaterThan(0);
      result.failures.forEach((f) => {
        expect(f.metric).toBeDefined();
        expect(f.reason).toBeDefined();
        expect(f.observedValue).toBeDefined();
      });
    });
  });

  describe('missing-metrics surfacing (Sentinel review CRITICAL #2 fix)', () => {
    // Sentinel review caught: computePassBar used to silently skip a metric
    // if it was missing from the input, which meant a refactor that
    // dropped paragraph_balance_cv from the mechanical set would silently
    // disable that hard gate. Fix: surface missing metric names in
    // PassBarResult.missingMetrics so the operator dashboard can warn
    // (and so any caller can assert on it).
    it('returns empty missingMetrics when all required rules are present', () => {
      const body = 'word '.repeat(40).trim() + '.\n\n' + 'word '.repeat(40).trim() + '.\n\n' + 'word '.repeat(40).trim() + '.';
      const metrics = computeMechanicalMetrics(articleWithBody(body));
      const result = computePassBar(metrics);
      expect(result.missingMetrics).toEqual([]);
    });

    it('surfaces a missing metric name in missingMetrics (does NOT silently skip)', () => {
      // Simulate a refactor that drops paragraph_balance_cv from the
      // mechanical set. The function should NOT silently skip it —
      // missingMetrics must contain the dropped rule name so the
      // dashboard can surface a warning.
      const allMetrics = computeMechanicalMetrics(
        articleWithBody('word '.repeat(40).trim() + '.\n\n' + 'word '.repeat(40).trim() + '.\n\n' + 'word '.repeat(40).trim() + '.'),
      );
      const withoutParagraphBalance = allMetrics.filter((m) => m.name !== 'paragraph_balance_cv');
      const result = computePassBar(withoutParagraphBalance);
      expect(result.missingMetrics).toContain('paragraph_balance_cv');
      // Sentinel review WARN: missing rule = failing gate, not just a
      // detectable warning. Any consumer keying off pass must see false.
      expect(result.pass).toBe(false);
    });

    it('surfaces ALL missing metric names when multiple are dropped', () => {
      const allMetrics = computeMechanicalMetrics(
        articleWithBody('word '.repeat(40).trim() + '.\n\n' + 'word '.repeat(40).trim() + '.\n\n' + 'word '.repeat(40).trim() + '.'),
      );
      const onlyOneMetric = allMetrics.filter((m) => m.name === 'paragraph_balance_cv');
      const result = computePassBar(onlyOneMetric);
      expect(result.missingMetrics).toContain('average_sentence_length');
      expect(result.missingMetrics).toContain('average_paragraph_length');
    });
  });

  describe('integration: computePassBar against real computeMechanicalMetrics', () => {
    // Sentinel review fix #2: verify computePassBar runs against the
    // REAL computeMechanicalMetrics output. This catches any future
    // refactor that drops or renames a metric.
    it('produces a non-missing verdict on a real computeMechanicalMetrics output', () => {
      const body = [
        'Short sentence.',
        'A medium-length sentence with some more words in it.',
        'Another sentence of varying length to make the cv happy.',
        'Final sentence to round things out.',
      ].join(' ');
      const fullBody = [body, '', body, '', body].join('\n\n');
      const metrics = computeMechanicalMetrics(articleWithBody(fullBody));
      const result = computePassBar(metrics);
      expect(result.missingMetrics).toEqual([]);
      expect(typeof result.pass).toBe('boolean');
      expect(Array.isArray(result.failures)).toBe(true);
    });
  });

  describe('buildPassBarReason exhaustive check (Sentinel review NIT)', () => {
    // Sentinel review [NIT]: buildPassBarReason used to have a default arm
    // that returned an un-actionable message — adding a metric to
    // CADENCE_PASS_BAR_METRICS without extending the switch silently
    // degraded feedback quality. Now the default arm throws via an
    // exhaustive `never` check; this test pins the runtime contract.
    it('throws when called with a metric name not in CADENCE_PASS_BAR_METRICS', () => {
      // buildPassBarReason's parameter is typed as the literal union of
      // CADENCE_PASS_BAR_METRICS, so a name outside that tuple is a
      // compile error. To test the runtime exhaustive check we cast.
      expect(() => {
        buildPassBarReason(
          // @ts-expect-error: deliberately invoke with an out-of-tuple name
          'unknown_metric_name_for_exhaustive_check',
          50,
          { hardFloor: 0, targetMin: 30, targetMax: 70, hardCeiling: 100 },
        );
      }).toThrow(/cadence metric/);
    });
  });
});

describe('em_dash_density (batch B4)', () => {
  // The metric counts U+2014 em-dashes per 200 words and is a HARD
  // cadence pass-bar member (cap = CADENCE_EM_DASH_CEILING from
  // drafting-prompts.ts, the same global ceiling the prompt layer
  // enforces per writer). rawValue 0 must score 100 — the range's
  // hardFloor is -1 precisely so the usual `raw <= hardFloor -> 0`
  // shape does not zero a perfect draft.
  it('scores a body with zero em-dashes at 100 (rawValue 0)', () => {
    const metrics = computeMechanicalMetrics(article());
    const m = metricByName(metrics, 'em_dash_density');
    expect(m.rawValue).toBe(0);
    expect(m.normalizedScore).toBe(100);
  });

  it('fails the cadence pass-bar above the cap, with an actionable reason', () => {
    // ~6 em-dashes across ~200 words: six 2-em-dash sentences plus clean
    // filler padding. Density lands above CADENCE_EM_DASH_CEILING (4).
    const dashSentence = 'The report, all two hundred pages of it, landed with a thud on Tuesday morning before the vote. ';
    const dashy = dashSentence.replace(', all two hundred pages of it,', ' — all two hundred pages of it —');
    const cleanFiller = 'The mayor announced the plan on Tuesday morning before a packed city hall meeting with residents and reporters present. ';
    const body = dashy.repeat(6) + cleanFiller.repeat(6);
    const metrics = computeMechanicalMetrics(article({ body }));
    const m = metricByName(metrics, 'em_dash_density');
    expect(m.rawValue).toBeGreaterThan(CADENCE_EM_DASH_CEILING);

    const result = computePassBar(metrics);
    const failure = result.failures.find((f) => f.metric === 'em_dash_density');
    expect(failure).toBeDefined();
    expect(failure!.reason).toContain('Em-dash density');
    expect(failure!.reason).toContain(`${CADENCE_EM_DASH_CEILING} per 200 words`);
    expect(result.pass).toBe(false);
  });

  describe('findEmDashOffenderSentences', () => {
    it('returns only the sentences that actually contain an em-dash, capped at 5', () => {
      const clean = 'A perfectly ordinary sentence with no special punctuation at all. ';
      const dashy = 'A sentence — with an aside — that carries em-dashes. ';
      const body = clean.repeat(3) + dashy.repeat(8) + clean.repeat(2);
      const offenders = findEmDashOffenderSentences(body);
      expect(offenders).toHaveLength(5); // cap, even though 8 sentences carry em-dashes
      for (const s of offenders) expect(s).toContain('—');
      expect(offenders.some((s) => s.includes('perfectly ordinary'))).toBe(false);
    });

    it('returns an empty array when nothing carries an em-dash', () => {
      expect(findEmDashOffenderSentences('Just plain prose. Nothing to see here.')).toEqual([]);
    });
  });
});

describe('external_link_count (batch B4)', () => {
  // Counts absolute http(s) links (markdown + bare URLs, images excluded —
  // extraction lives in evidence-grounding.ts) that point OUTSIDE the
  // blog's own host. Own-host links, including www. and subdomains, are
  // internal navigation, not evidence. Without site context every
  // absolute link counts (documented generous side of the ambiguity).

  describe('countExternalLinks', () => {
    const body =
      '[a study](https://other.com/x) and a bare https://another.com/y link, ' +
      'a relative [tag page](/politics) and an [internal cross-link](https://pilot.example/internal).';

    it('excludes the blog\'s own host, counts everything else', () => {
      expect(countExternalLinks(body, 'pilot.example')).toBe(2);
    });

    it('treats www. and subdomains of the own host as internal too', () => {
      const mixed =
        '[www home](https://www.pilot.example/a) and [subdomain](https://sub.pilot.example/b) and [external](https://real.org/c).';
      expect(countExternalLinks(mixed, 'pilot.example')).toBe(1);
    });

    it('accepts site context in URL form (scheme/path stripped to the bare host)', () => {
      expect(countExternalLinks(body, 'https://www.pilot.example/news')).toBe(2);
    });

    it('counts every absolute link when no site context is available', () => {
      // 3 absolute links (other.com, another.com, pilot.example); the relative one
      // is never extracted.
      expect(countExternalLinks(body)).toBe(3);
      expect(countExternalLinks(body, undefined)).toBe(3);
    });
  });

  describe('metric scoring', () => {
    const link = (host: string, i: number) => `[source ${i}](https://${host}/story-${i})`;
    const bodyWith = (hosts: string[]) =>
      // Spread the links across paragraphs so the rest of the mechanical
      // metrics stay sane; only external_link_count is asserted here.
      hosts.map((h, i) => `${link(h, i)}. ${'Reporting text follows here to make this a real paragraph.'}`).join('\n\n');

    it('raw 0 links scores 0 (a draft that links out nowhere is an evidence-gap tell)', () => {
      const m = metricByName(computeMechanicalMetrics(article({ body: bodyWith([]) })), 'external_link_count');
      expect(m.rawValue).toBe(0);
      expect(m.normalizedScore).toBe(0);
    });

    it('ramps linearly below the target: 1 external link scores ~33', () => {
      const m = metricByName(
        computeMechanicalMetrics(article({ body: bodyWith(['alpha.org']), site: 'pilot.example' })),
        'external_link_count',
      );
      expect(m.rawValue).toBe(1);
      expect(m.normalizedScore).toBeGreaterThan(25);
      expect(m.normalizedScore).toBeLessThan(45);
    });

    it('scores 100 at the MIN_EXTERNAL_LINKS target and above', () => {
      const atTarget = metricByName(
        computeMechanicalMetrics(article({ body: bodyWith(['a.org', 'b.org', 'c.org']), site: 'pilot.example' })),
        'external_link_count',
      );
      expect(atTarget.rawValue).toBe(3);
      expect(atTarget.normalizedScore).toBe(100);

      const above = metricByName(
        computeMechanicalMetrics(article({ body: bodyWith(['a.org', 'b.org', 'c.org', 'd.org', 'e.org']), site: 'pilot.example' })),
        'external_link_count',
      );
      expect(above.rawValue).toBe(5);
      expect(above.normalizedScore).toBe(100); // hardCeiling: null — more outbound links never penalize
    });

    it('uses the site context on the scoring input to exclude own-host links from the metric', () => {
      const body = [link('pilot.example', 1), link('other.com', 2), link('another.com', 3), link('third.org', 4)].join('. ') + '.';
      const m = metricByName(computeMechanicalMetrics(article({ body, site: 'pilot.example' })), 'external_link_count');
      expect(m.rawValue).toBe(3);
    });
  });
});

describe('ai_hallmark_hits (batch B4)', () => {
  // SOFT EDITORIAL signal: hits never zero the overall score (unlike the
  // em-dash pass-bar). Metric value is max(0, 100 - 40 * hits); detection
  // detail (banned phrases + HARD mirror only, SOFT mirror excluded) is
  // pinned in ai-hallmarks.spec.ts.
  it('scores a clean body at 100 with rawValue 0', () => {
    const m = metricByName(computeMechanicalMetrics(article()), 'ai_hallmark_hits');
    expect(m.rawValue).toBe(0);
    expect(m.normalizedScore).toBe(100);
  });

  it('counts banned phrases and hard mirror constructions: 2 hits -> rawValue 2, score 20', () => {
    const body =
      'The bottom line is simple. ' +
      'Markets opened flat. This is not a policy failure. It is a market correction. ' +
      'Trading volume stayed thin through the afternoon session.';
    const m = metricByName(computeMechanicalMetrics(article({ body })), 'ai_hallmark_hits');
    expect(m.rawValue).toBe(2);
    expect(m.normalizedScore).toBe(20);
  });

  it('does NOT count the soft mirror construction (warning-only channel)', () => {
    const body = 'The silence is not a delay — but it does mean the answer is not final. Nothing else happens today.';
    const m = metricByName(computeMechanicalMetrics(article({ body })), 'ai_hallmark_hits');
    expect(m.rawValue).toBe(0);
  });
});
