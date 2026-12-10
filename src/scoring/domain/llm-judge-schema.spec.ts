import { buildJudgePrompt, parseLlmJudgeResponse } from './llm-judge-schema';
import type { ScorableArticle } from './ports/scoring.port';

function article(overrides: Partial<ScorableArticle> = {}): ScorableArticle {
  return {
    title: 'A Reasonably Sized Article Title About Something Real',
    excerpt: 'A short teaser summarizing what this article is actually about, in plain terms.',
    body: 'Paragraph one.\n\nParagraph two.',
    metadata: { metaDescription: 'A meta description of about the right length for search engines to display in full without truncation here.', tags: ['news'] },
    sources: [],
    ...overrides,
  };
}

function fullJudgeResponse(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    numeric_consistency: { score: 90, conflicts: [] },
    headline_body_alignment: { score: 85 },
    unsupported_statistics: { score: 80, flagged: [] },
    unsupported_citations: { score: 75, flagged: [] },
    title_quality: { score: 88 },
    excerpt_quality: { score: 92 },
    ...overrides,
  };
}

describe('parseLlmJudgeResponse', () => {
  it('parses unsupported_citations into unsupportedCitations, same shape as unsupported_statistics', () => {
    const raw = fullJudgeResponse({
      unsupported_citations: {
        score: 40,
        flagged: [{ citation: "Michael Wolff's book *All or Nothing*", reason: 'Not present in this article\'s own real sources.' }],
      },
    });
    const result = parseLlmJudgeResponse(JSON.stringify(raw));
    expect(result).not.toBeNull();
    expect(result!.unsupportedCitations.score).toBe(40);
    expect(result!.unsupportedCitations.flagged).toHaveLength(1);
    expect(result!.unsupportedCitations.flagged[0].citation).toContain('All or Nothing');
  });

  it('returns null (not a crash) when unsupported_citations is missing from the response — same required-field behavior as the other 5 dimensions', () => {
    const raw = fullJudgeResponse();
    delete (raw as { unsupported_citations?: unknown }).unsupported_citations;
    expect(parseLlmJudgeResponse(JSON.stringify(raw))).toBeNull();
  });

  it('defaults flagged to an empty array when the judge omits it but includes a valid score', () => {
    const raw = fullJudgeResponse({ unsupported_citations: { score: 100 } });
    const result = parseLlmJudgeResponse(JSON.stringify(raw));
    expect(result!.unsupportedCitations.flagged).toEqual([]);
  });
});

describe('buildJudgePrompt', () => {
  it('lists the real sources so the judge can cross-check named citations against them, not its own recollection', () => {
    const prompt = buildJudgePrompt(article({ sources: ['https://example.com/real-article'] }));
    expect(prompt).toContain('REAL SOURCES actually retrieved via web search for this article: https://example.com/real-article');
  });

  it('says "none" rather than an empty list when no sources were found — an honest signal, not silence', () => {
    const prompt = buildJudgePrompt(article({ sources: [] }));
    expect(prompt).toContain('REAL SOURCES actually retrieved via web search for this article: none.');
  });

  it('surfaces an italicized title as a named-citation candidate hint', () => {
    const prompt = buildJudgePrompt(article({ body: 'The documentary *Art of the Surge* covered the campaign.' }));
    expect(prompt).toContain('Named-source candidates found mechanically');
    expect(prompt).toContain('Art of the Surge');
  });

  it('surfaces a "book ..." phrase as a named-citation candidate even without italics', () => {
    const prompt = buildJudgePrompt(article({ body: "Wolff's 2025 book All or Nothing described her as a gatekeeper." }));
    expect(prompt).toContain('Named-source candidates found mechanically');
    expect(prompt).toContain('book All or Nothing');
  });

  it('omits the named-citation hint line entirely when nothing triggers it', () => {
    const prompt = buildJudgePrompt(article({ body: 'A plain paragraph with no specific named sources at all.' }));
    expect(prompt).not.toContain('Named-source candidates found mechanically');
  });

  it('asks for 6 dimensions, including unsupported_citations, in the required JSON shape', () => {
    const prompt = buildJudgePrompt(article());
    expect(prompt).toContain('Score this article on 6 dimensions');
    expect(prompt).toContain('"unsupported_citations": {"score": 0, "flagged": [{"citation": "", "reason": ""}]}');
  });
});
