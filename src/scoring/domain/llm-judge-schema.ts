/**
 * The 6 EQ metrics that need real semantic judgment, answered by ONE
 * combined LLM call (not 6 separate calls) to keep cost bounded — see
 * scoring.port.ts's doc comment. All scores stay on the same
 * "higher is better" polarity, including unsupportedStatistics and
 * unsupportedCitations (despite the public metric names
 * unsupported_statistic_penalty/unsupported_citation_penalty) —
 * deliberately, to avoid a real class of bug: someone averaging all 18
 * scores and forgetting one is secretly inverted. Flip polarity only
 * at presentation time if a UI ever wants to show it as a "penalty."
 *
 * unsupported_citations added 2026-08-21, live: a real drafted article
 * cited a specific book title and an anecdote that an independent
 * fact-check couldn't confirm. unsupported_statistics already catches
 * bare numbers with no nearby attribution; this catches the sibling
 * risk — a specific, checkable-sounding NAMED source (a book, report,
 * study, documentary) that isn't backed by any of this article's own
 * real `sources` (the URLs actually surfaced via web search this
 * session). This is honest about its own limit: the judge has no live
 * internet access either, so it cannot independently verify a citation
 * is real — it can only check whether the draft's own real sources
 * support it. A citation absent from `sources` is a real risk signal
 * (it wasn't grounded in anything this session actually retrieved), not
 * proof of fabrication.
 */
import { z } from 'zod';
import { NUMBER_RE, ATTRIBUTION_RE } from '../../eq-ce/style-vector';
import { stripJsonFences } from '../../drafting/domain/drafting-prompts';
import type { LlmJudgeResult } from '../../drafting/domain/ports/llm.port';
import type { ScorableArticle } from './ports/scoring.port';

const scoreField = z.number().min(0).max(100);

const judgeResponseSchema = z.object({
  numeric_consistency: z.object({
    score: scoreField,
    conflicts: z.array(z.object({ claim_a: z.string(), claim_b: z.string(), explanation: z.string() })).default([]),
  }),
  headline_body_alignment: z.object({ score: scoreField, explanation: z.string().default('') }),
  unsupported_statistics: z.object({
    score: scoreField,
    flagged: z.array(z.object({ statistic: z.string(), reason: z.string() })).default([]),
  }),
  unsupported_citations: z.object({
    score: scoreField,
    flagged: z.array(z.object({ citation: z.string(), reason: z.string() })).default([]),
  }),
  title_quality: z.object({ score: scoreField, explanation: z.string().default('') }),
  excerpt_quality: z.object({ score: scoreField, explanation: z.string().default('') }),
});

export function parseLlmJudgeResponse(text: string): Omit<LlmJudgeResult, 'usage'> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonFences(text));
  } catch {
    return null;
  }
  const result = judgeResponseSchema.safeParse(parsed);
  if (!result.success) return null;
  const d = result.data;
  return {
    numericConsistency: {
      score: d.numeric_consistency.score,
      conflicts: d.numeric_consistency.conflicts.map((c) => ({ claimA: c.claim_a, claimB: c.claim_b, explanation: c.explanation })),
    },
    headlineBodyAlignment: d.headline_body_alignment,
    unsupportedStatistics: { score: d.unsupported_statistics.score, flagged: d.unsupported_statistics.flagged },
    unsupportedCitations: { score: d.unsupported_citations.score, flagged: d.unsupported_citations.flagged },
    titleQuality: d.title_quality,
    excerptQuality: d.excerpt_quality,
  };
}

/** Sent once, only if the judge's response failed to parse as the required JSON shape. */
export const JUDGE_JSON_REPROMPT =
  'That was not valid JSON matching the required shape. Output ONLY the JSON object described above — no ' +
  'markdown code fences, no commentary, nothing before or after it.';

const NUMBER_CONTEXT_WINDOW = 40;

/** Mechanically pre-extract numbers-with-context and pre-flag unattributed-statistic candidates — a cheap precision/recall boost for a call that would otherwise have to re-derive everything from raw prose. */
function extractNumberHints(body: string): string[] {
  const hints: string[] = [];
  let match: RegExpExecArray | null;
  const re = new RegExp(NUMBER_RE.source, NUMBER_RE.flags);
  while ((match = re.exec(body)) !== null) {
    const start = Math.max(0, match.index - NUMBER_CONTEXT_WINDOW);
    const end = Math.min(body.length, match.index + match[0].length + NUMBER_CONTEXT_WINDOW);
    hints.push(`"...${body.slice(start, end).trim()}..."`);
  }
  return hints;
}

/** Markdown emphasis around a title — how these drafts commonly render a book/documentary/series title (e.g. "*Art of the Surge*"). */
const ITALICIZED_TITLE_RE = /\*([^*\n]{2,80})\*/g;
/** Phrases that typically precede a SPECIFIC, checkable named source — a book, report, study, documentary, or series — as opposed to a generic outlet mention ("the Times reported", "according to CNN"), which needs no such cross-check. */
const NAMED_SOURCE_TRIGGER_RE = /\b(?:book|memoir|documentary|docuseries|film|report|study|series)\b[^.!?]{0,60}/gi;
const MAX_CITATION_CANDIDATES = 15;

/** Mechanically pre-flag candidate named-source citations — same precision/recall-boost reasoning as extractUnattributedCandidates below, capped so a citation-heavy article doesn't bloat the prompt. */
function extractNamedCitationCandidates(body: string): string[] {
  const candidates = new Set<string>();
  let match: RegExpExecArray | null;
  const italicRe = new RegExp(ITALICIZED_TITLE_RE.source, ITALICIZED_TITLE_RE.flags);
  while ((match = italicRe.exec(body)) !== null) candidates.add(match[1].trim());
  const triggerRe = new RegExp(NAMED_SOURCE_TRIGGER_RE.source, NAMED_SOURCE_TRIGGER_RE.flags);
  while ((match = triggerRe.exec(body)) !== null) candidates.add(match[0].trim());
  return Array.from(candidates).slice(0, MAX_CITATION_CANDIDATES);
}

function extractUnattributedCandidates(body: string): string[] {
  const sentences = body.split(/(?<=[.!?])\s+/);
  const candidates: string[] = [];
  const numberRe = new RegExp(NUMBER_RE.source, NUMBER_RE.flags);
  const attributionRe = new RegExp(ATTRIBUTION_RE.source, ATTRIBUTION_RE.flags);
  for (let i = 0; i < sentences.length; i++) {
    if (!numberRe.test(sentences[i])) continue;
    const window = [sentences[i - 1], sentences[i], sentences[i + 1]].filter(Boolean).join(' ');
    if (!attributionRe.test(window)) candidates.push(sentences[i].trim());
  }
  return candidates;
}

export function buildJudgePrompt(article: ScorableArticle): string {
  const numberHints = extractNumberHints(article.body);
  const unattributedCandidates = extractUnattributedCandidates(article.body);
  const citationCandidates = extractNamedCitationCandidates(article.body);

  return [
    'You are an editorial quality judge. Score this article on 6 dimensions and return ONLY a single JSON ' +
      'object — no markdown code fences, no commentary, nothing before or after it.',
    '',
    `TITLE: ${article.title}`,
    `EXCERPT: ${article.excerpt}`,
    'BODY:',
    article.body,
    '',
    article.sources.length > 0
      ? `REAL SOURCES actually retrieved via web search for this article: ${article.sources.join(', ')}`
      : 'REAL SOURCES actually retrieved via web search for this article: none.',
    '',
    'Score each dimension 0-100, higher is always better on every field (including unsupported_statistics and ' +
      'unsupported_citations — 100 means fully supported, not "fully penalized"):',
    '',
    '- numeric_consistency.score: 100 if every number, statistic, date, or count mentioned more than once is ' +
      'consistent across all mentions (including different phrasings of the same quantity, e.g. "20%" and ' +
      '"one in five"). Score down for each genuine contradiction (a number that changes meaning or value between ' +
      'mentions, not just different-but-compatible numbers describing different things). List every conflict ' +
      'found in conflicts (empty array if none), each as {claim_a, claim_b, explanation}.',
    numberHints.length > 0 ? `  Numbers found in the article, with context: ${numberHints.join('; ')}` : '',
    '- headline_body_alignment.score: 100 if the body fully delivers on everything the title promises or ' +
      'implies, with no bait-and-switch. Score down for promised content that is missing, a title that ' +
      'overstates/sensationalizes beyond what the body supports, or a title so vague it promises nothing checkable.',
    '- unsupported_statistics.score: 100 if every specific statistic or quantified claim is attributed to a ' +
      'source (a named study, organization, or one of this article\'s own sources) or is common/undisputed ' +
      'knowledge not requiring a citation. Score down per statistic that reads as authoritative/surprising but ' +
      'has no attribution nearby. Use your own judgment on the candidates below — some may be adequately ' +
      'supported by context, and you may find others they missed. List each genuinely unsupported one in ' +
      'flagged as {statistic, reason}.',
    unattributedCandidates.length > 0
      ? `  Candidate sentences with no nearby attribution found mechanically: ${unattributedCandidates.map((c) => `"${c}"`).join('; ')}`
      : '',
    '- unsupported_citations.score: 100 if every SPECIFIC named source mentioned (a book title, a specific ' +
      'report, study, documentary, or series — NOT a generic outlet like "the Times" or "CNN", which needs no ' +
      "cross-check) is either plausibly backed by one of the REAL SOURCES listed above, or is common, " +
      'easily-verifiable public knowledge. Score down for any named citation that reads as specific/checkable ' +
      "but has no real source here to back it — you cannot verify these are real yourself (you have no live " +
      'search access in this judging call), so judge groundedness against the real sources actually provided, ' +
      'not your own recollection. List each flagged one as {citation, reason}.',
    citationCandidates.length > 0
      ? `  Named-source candidates found mechanically: ${citationCandidates.map((c) => `"${c}"`).join('; ')}`
      : '',
    '- title_quality.score: clarity (immediately understandable), accuracy (not overstated relative to the ' +
      'body), and being genuinely compelling without clickbait or vagueness. 90-100 clear/accurate/compelling, ' +
      '60-89 clear but flat, 30-59 vague or mildly clickbait-y, 0-29 misleading or pure clickbait.',
    '- excerpt_quality.score: whether the excerpt accurately previews the article\'s actual content/angle (not ' +
      'generic or misleading) and reads well as standalone teaser copy. Same 90/60/30/0 anchors as title_quality.',
    '',
    'Required JSON shape:',
    '{"numeric_consistency": {"score": 0, "conflicts": [{"claim_a": "", "claim_b": "", "explanation": ""}]}, ' +
      '"headline_body_alignment": {"score": 0, "explanation": ""}, "unsupported_statistics": {"score": 0, ' +
      '"flagged": [{"statistic": "", "reason": ""}]}, "unsupported_citations": {"score": 0, "flagged": ' +
      '[{"citation": "", "reason": ""}]}, "title_quality": {"score": 0, "explanation": ""}, ' +
      '"excerpt_quality": {"score": 0, "explanation": ""}}',
  ]
    .filter((line) => line !== '')
    .join('\n');
}
