import {
  buildClaimRevisionFeedback,
  buildClaimVerificationPrompt,
  buildFactCheckWarning,
  parseClaimVerificationResponse,
  CLAIM_VERIFY_JSON_REPROMPT,
} from './claim-verification';
import type { ClaimVerificationResult, VerifiedClaim } from './ports/llm.port';

const LEDGER: VerifiedClaim[] = [
  {
    id: 'c1',
    claim: 'The UK unlocks at 00:00 GMT.',
    source_url: 'https://gtavice.net/x',
    tier: 'secondary',
    source_date: '2026-11-01',
    derived: false,
    quote: 'The UK store page lists a midnight GMT unlock for the release date.',
    status: 'reported',
  },
];

const EVIDENCE = [
  { url: 'https://example.com/study', content: 'The trial tracked 267 participants over fourteen months.' },
];

describe('buildClaimVerificationPrompt', () => {
  it('includes the body, the claim ledger, the evidence snippets, and the required JSON shape', () => {
    const prompt = buildClaimVerificationPrompt('The article body text.', LEDGER, EVIDENCE);
    expect(prompt).toContain('The article body text.');
    expect(prompt).toContain('The UK unlocks at 00:00 GMT.');
    expect(prompt).toContain('https://gtavice.net/x');
    expect(prompt).toContain('https://example.com/study');
    expect(prompt).toContain('267 participants');
    expect(prompt).toContain('"verdicts"');
    expect(prompt).toContain('internal_contradictions');
    expect(prompt).toContain('misrepresentations');
    expect(prompt).toContain('"supported|contradicted|unsupported"');
  });

  it('is self-contained — it references no prior conversation', () => {
    const prompt = buildClaimVerificationPrompt('body', LEDGER, EVIDENCE);
    expect(prompt).toContain('assume no prior conversation exists');
    expect(prompt.toLowerCase()).not.toContain('the conversation above');
  });

  it('states explicitly that there is no live search access', () => {
    const prompt = buildClaimVerificationPrompt('body', LEDGER, EVIDENCE);
    expect(prompt).toContain('NO live search access');
  });

  it('handles empty evidence with an explicit note rather than omitting the section', () => {
    const prompt = buildClaimVerificationPrompt('body', LEDGER, []);
    expect(prompt).toContain('NONE — the draft was written without web research');
  });

  it('handles an empty ledger with an explicit note', () => {
    const prompt = buildClaimVerificationPrompt('body', [], EVIDENCE);
    expect(prompt).toContain('VERIFIED CLAIM LEDGER: none was captured');
  });

  it('caps evidence snippets', () => {
    const lots = Array.from({ length: 30 }, (_, i) => ({ url: `https://e${i}.com`, content: 'x'.repeat(2000) }));
    const prompt = buildClaimVerificationPrompt('body', LEDGER, lots);
    expect(prompt).toContain('(20 of 30)');
  });

  it('round-2: instructs the verifier to pair tagged sentences with their ledger claims and quotes', () => {
    const prompt = buildClaimVerificationPrompt('The body. [c1]', LEDGER, EVIDENCE);
    expect(prompt).toContain('USE THEM');
    expect(prompt).toContain('no claim tag');
    // The ledger lines carry the id, status, and the source quote.
    expect(prompt).toContain('c1. [secondary; reported]');
    expect(prompt).toContain('source quote:');
  });
});

describe('parseClaimVerificationResponse', () => {
  it('parses a valid fenced response into camelCase result', () => {
    const raw = JSON.stringify({
      verdicts: [
        { claim: 'The UK unlocks at 00:00 GMT', verdict: 'supported', evidence_url: 'https://gtavice.net/x', note: 'window 11' },
        { claim: 'The unlock is global', verdict: 'contradicted', evidence_url: 'https://gtavice.net/x' },
        { claim: 'Sales will double', verdict: 'unsupported', evidence_url: null },
      ],
      internal_contradictions: [{ claim_a: 'global unlock', claim_b: '15 regional windows', explanation: 'cannot both be true' }],
      misrepresentations: [{ source_url: 'https://nbc.com/a', article_says: 'Xbox players wait extra hours', source_says: 'Xbox pre-orders may have an advantage' }],
    });
    const parsed = parseClaimVerificationResponse(`\`\`\`json\n${raw}\n\`\`\``);
    expect(parsed).not.toBeNull();
    expect(parsed!.verdicts).toHaveLength(3);
    expect(parsed!.verdicts[0]).toMatchObject({
      claim: 'The UK unlocks at 00:00 GMT',
      verdict: 'supported',
      evidenceUrl: 'https://gtavice.net/x',
    });
    expect(parsed!.verdicts[1].verdict).toBe('contradicted');
    expect(parsed!.verdicts[2]).toMatchObject({ verdict: 'unsupported', evidenceUrl: null });
    expect(parsed!.internalContradictions[0]).toMatchObject({ claimA: 'global unlock', claimB: '15 regional windows' });
    expect(parsed!.misrepresentations[0]).toMatchObject({
      sourceUrl: 'https://nbc.com/a',
      articleSays: 'Xbox players wait extra hours',
      sourceSays: 'Xbox pre-orders may have an advantage',
    });
  });

  it('defaults the optional arrays when the model omits them', () => {
    const parsed = parseClaimVerificationResponse(JSON.stringify({ verdicts: [] }));
    expect(parsed).toEqual({ verdicts: [], internalContradictions: [], misrepresentations: [] });
  });

  it('returns null on invalid JSON and on schema violations', () => {
    expect(parseClaimVerificationResponse('not json')).toBeNull();
    expect(
      parseClaimVerificationResponse(JSON.stringify({ verdicts: [{ claim: 'x', verdict: 'maybe', evidence_url: null }] })),
    ).toBeNull();
    // evidence_url is required (nullable) — a missing key is a violation.
    expect(
      parseClaimVerificationResponse(JSON.stringify({ verdicts: [{ claim: 'x', verdict: 'supported' }] })),
    ).toBeNull();
  });

  it('exports a corrective reprompt', () => {
    expect(CLAIM_VERIFY_JSON_REPROMPT).toContain('valid JSON');
  });
});

describe('buildFactCheckWarning', () => {
  const clean: ClaimVerificationResult = {
    verdicts: [
      { claim: 'a', verdict: 'supported', evidenceUrl: 'https://x.example.com' },
      { claim: 'b', verdict: 'supported', evidenceUrl: null },
    ],
    internalContradictions: [],
    misrepresentations: [],
  };

  it('returns null when everything is supported', () => {
    expect(buildFactCheckWarning(clean)).toBeNull();
  });

  it('warns on a single contradicted claim — the high-signal class — with its note', () => {
    const warning = buildFactCheckWarning({
      ...clean,
      verdicts: [
        ...clean.verdicts,
        {
          claim: 'the UK is among the earliest regions',
          verdict: 'contradicted',
          evidenceUrl: 'https://gtavice.net/x',
          note: 'the source lists the UK in wave 2',
        },
      ],
    });
    expect(warning).toContain('Fact-check pass (LLM, report-only)');
    expect(warning).toContain('CONTRADICTED');
    expect(warning).toContain('the UK is among the earliest regions');
    expect(warning).toContain('https://gtavice.net/x');
    expect(warning).toContain('the source lists the UK in wave 2');
  });

  it('warns on internal contradictions — the "global" vs "15 windows" class', () => {
    const warning = buildFactCheckWarning({
      ...clean,
      internalContradictions: [{ claimA: 'a global 05:00 UTC unlock', claimB: '15 separate regional windows', explanation: 'both cannot be true' }],
    });
    expect(warning).toContain('internal contradiction');
    expect(warning).toContain('both cannot be true');
  });

  it('warns on misrepresented sources — the Notebookcheck class', () => {
    const warning = buildFactCheckWarning({
      ...clean,
      misrepresentations: [{ sourceUrl: 'https://nbc.com/a', articleSays: 'Xbox players may wait extra hours', sourceSays: 'Xbox pre-orders may have an advantage' }],
    });
    expect(warning).toContain('misrepresented');
    expect(warning).toContain('Xbox pre-orders may have an advantage');
  });

  it('stays silent on a few unsupported claims but warns past the threshold', () => {
    const few: ClaimVerificationResult = {
      ...clean,
      verdicts: [...clean.verdicts, { claim: 'u1', verdict: 'unsupported', evidenceUrl: null }, { claim: 'u2', verdict: 'unsupported', evidenceUrl: null }],
    };
    expect(buildFactCheckWarning(few)).toBeNull();
    const many: ClaimVerificationResult = {
      ...clean,
      verdicts: [
        ...clean.verdicts,
        ...Array.from({ length: 5 }, (_, i) => ({ claim: `u${i}`, verdict: 'unsupported' as const, evidenceUrl: null })),
      ],
    };
    const warning = buildFactCheckWarning(many);
    expect(warning).toContain('5 claim(s) not covered by any retrieved snippet');
  });

  it('truncates long lists with a +N more note', () => {
    const warning = buildFactCheckWarning({
      ...clean,
      verdicts: [
        ...clean.verdicts,
        ...Array.from({ length: 6 }, (_, i) => ({ claim: `c${i}`, verdict: 'contradicted' as const, evidenceUrl: null })),
      ],
    });
    expect(warning).toContain('(+3 more)');
  });
});

describe('buildClaimRevisionFeedback', () => {
  it('returns null when every verdict is supported', () => {
    expect(
      buildClaimRevisionFeedback([{ claim: 'a', verdict: 'supported', evidenceUrl: 'https://x.example.com' }]),
    ).toBeNull();
  });

  it('lists only failed claims, with evidence URL and note, and a bounded instruction', () => {
    const feedback = buildClaimRevisionFeedback([
      { claim: 'the unlock is global', verdict: 'contradicted', evidenceUrl: 'https://gtavice.net/x', note: '15 regional windows listed' },
      { claim: 'sales will double by March', verdict: 'unsupported', evidenceUrl: null },
      { claim: 'the UK unlocks at 00:00 GMT', verdict: 'supported', evidenceUrl: 'https://gtavice.net/x' },
    ]);
    expect(feedback).not.toBeNull();
    expect(feedback).toContain('[contradicted] "the unlock is global"');
    expect(feedback).toContain('https://gtavice.net/x');
    expect(feedback).toContain('15 regional windows listed');
    expect(feedback).toContain('[unsupported] "sales will double by March"');
    // Supported claims must not appear — the feedback is targeted.
    expect(feedback).not.toContain('the UK unlocks at 00:00 GMT');
    expect(feedback).toContain('Fix EXACTLY the claims listed below');
    expect(feedback).toContain('Do not touch any other sentence');
  });

  it('returns null for an empty verdict list', () => {
    expect(buildClaimRevisionFeedback([])).toBeNull();
  });
});
