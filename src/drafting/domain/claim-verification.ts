/**
 * Layer 3 — the independent per-claim verification pass.
 *
 * What the deterministic layers can never catch, by construction: a draft
 * that contradicts ITS OWN retrieved evidence, misrepresents a source it
 * actually fetched, or states internal contradictions (e.g. calling a
 * release "global" two paragraphs after cataloguing 15 regional windows —
 * all three observed on a real EQ gaming draft, external-review caught,
 * 2026-10). These are semantic checks, so this layer makes ONE bounded
 * non-tool LLM call and diffs the draft's disputable claims against the
 * exact search evidence the model was shown.
 *
 * Phase 4 upgrade (external review): the old pass ran in the same context
 * as the draft (self-grading) and returned yes/no without per-claim
 * verdicts. Now:
 *   - INDEPENDENCE: the adapters start a fresh message list, and the
 *     prompt is fully self-contained — article body, the Phase-3 verified
 *     claim ledger, and the evidence snippets are all inline. No prior
 *     drafting conversation leaks in; the verifier cannot grade its own
 *     homework.
 *   - PER-CLAIM VERDICTS: the model returns one verdict
 *     (supported|contradicted|unsupported, with evidence_url + note) per
 *     disputable claim, capped at 20. Failed verdicts become targeted,
 *     bounded rewrite feedback via buildClaimRevisionFeedback — plugged
 *     into the rewrite loop in draft-article.use-case.ts as an additional
 *     feedback section, injected at most once.
 *   - Report-only for the job warning: same channel as the grounding and
 *     repetition checks.
 *
 * Honest limits, stated because operators will read the warning:
 *   - The verifier sees the same short snippets the drafter saw. A claim
 *     can be TRUE yet "unsupported" here because no snippet covers it —
 *     that verdict means "not in this article's own research", not
 *     "false". Unsupported claims only trigger a warning past a threshold
 *     (see buildFactCheckWarning), to keep the signal useful.
 *   - A claim can also be wrong in ways the snippets can't expose
 *     (geography slips, bad arithmetic on retrieved numbers) — the
 *     deterministic consistency-check.ts covers the mechanical number
 *     side; this pass covers the semantic side.
 *
 * The verifier has no live search access: it judges groundedness against
 * the provided evidence, not its own recollection — same contract as the
 * EQ judge's unsupported_citations dimension.
 */
import { z } from 'zod';
import { stripJsonFences } from './drafting-prompts';
import type { ClaimVerificationResult, ClaimVerdictEntry, VerifiedClaim } from './ports/llm.port';

/** Caps so a research-heavy article doesn't blow up the verification prompt. */
const MAX_EVIDENCE_SNIPPETS = 20;
const MAX_SNIPPET_CHARS = 600;
const MAX_CLAIMS = 20;

const verdictSchema = z.object({
  claim: z.string(),
  verdict: z.enum(['supported', 'contradicted', 'unsupported']),
  evidence_url: z.string().nullable(),
  note: z.string().optional(),
});

const verificationResponseSchema = z.object({
  verdicts: z.array(verdictSchema).max(MAX_CLAIMS).default([]),
  internal_contradictions: z
    .array(z.object({ claim_a: z.string(), claim_b: z.string(), explanation: z.string() }))
    .default([]),
  misrepresentations: z
    .array(z.object({ source_url: z.string(), article_says: z.string(), source_says: z.string() }))
    .default([]),
});

export function parseClaimVerificationResponse(text: string): Omit<ClaimVerificationResult, 'usage'> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonFences(text));
  } catch {
    return null;
  }
  const result = verificationResponseSchema.safeParse(parsed);
  if (!result.success) return null;
  const d = result.data;
  return {
    verdicts: d.verdicts.map((v) => ({
      claim: v.claim,
      verdict: v.verdict,
      evidenceUrl: v.evidence_url,
      ...(v.note !== undefined ? { note: v.note } : {}),
    })),
    internalContradictions: d.internal_contradictions.map((c) => ({
      claimA: c.claim_a,
      claimB: c.claim_b,
      explanation: c.explanation,
    })),
    misrepresentations: d.misrepresentations.map((m) => ({
      sourceUrl: m.source_url,
      articleSays: m.article_says,
      sourceSays: m.source_says,
    })),
  };
}

/** Sent once, only if the verifier's response failed to parse as the required JSON shape. */
export const CLAIM_VERIFY_JSON_REPROMPT =
  'That was not valid JSON matching the required shape. Output ONLY the JSON object described above — no ' +
  'markdown code fences, no commentary, nothing before or after it.';

/**
 * Self-contained verification prompt: the article body, the verified
 * claim ledger, and the evidence snippets are ALL inline — the call runs
 * in a fresh message list, so nothing about the drafting conversation is
 * available to (or can bias) the verifier.
 */
export function buildClaimVerificationPrompt(
  articleBody: string,
  claims: readonly VerifiedClaim[],
  evidence: ReadonlyArray<{ url: string; content: string }>,
): string {
  const ledgerLines = claims
    .slice(0, MAX_CLAIMS)
    .map(
      (c) =>
        `${c.id}. [${c.tier}; ${c.status}] ${c.claim} (source: ${c.source_url})` +
        `${c.quote ? `\n   source quote: "${c.quote}"` : ''}`,
    );
  const snippets = evidence
    .slice(0, MAX_EVIDENCE_SNIPPETS)
    .map((e, i) => `[${i + 1}] ${e.url}\n${e.content.slice(0, MAX_SNIPPET_CHARS)}`);
  return [
    'You are an independent fact-checking pass evaluating a finished article. You have NO live search ' +
      'access — judge every claim only against the source snippets provided below (the exact research the ' +
      'drafter was shown). The article, its verified claim ledger, and the evidence are all included inline: ' +
      'assume no prior conversation exists. Return ONLY a single JSON object — no markdown code fences, ' +
      'no commentary, nothing before or after it.',
    '',
    'ARTICLE BODY:',
    articleBody,
    '',
    claims.length > 0
      ? `VERIFIED CLAIM LEDGER — the facts the drafter was permitted to use (${Math.min(claims.length, MAX_CLAIMS)} of ${claims.length}):\n${ledgerLines.join('\n')}`
      : 'VERIFIED CLAIM LEDGER: none was captured for this draft — verify every disputable claim against the snippets alone.',
    '',
    evidence.length > 0
      ? `SOURCE SNIPPETS the drafter was shown (${Math.min(evidence.length, MAX_EVIDENCE_SNIPPETS)} of ${evidence.length}):\n${snippets.join('\n\n')}`
      : 'SOURCE SNIPPETS the drafter was shown: NONE — the draft was written without web research. Every ' +
        'disputable factual claim is therefore "unsupported" here.',
    '',
    'Do all of the following:',
    `1. Extract up to ${MAX_CLAIMS} disputable factual claims from the article — specific numbers, prices, ` +
      'dates, times, rankings ("among the earliest"), quantities, cause-effect assertions, and claims attributed ' +
      'to a named source. The article body carries inline claim tags ([cN] or [cN, cM]) that pair each factual ' +
      'sentence with the ledger claims it rests on — USE THEM: the tag tells you which ledger evidence (and which ' +
      'source quote) to check the sentence against, so judge each tagged sentence against ITS claims only. ' +
      'A checkable factual sentence with NO tag is itself a finding: verdict it "unsupported" with note ' +
      '"no claim tag". Cross-check the claim ledger: a draft claim that paraphrases a ledger entry is still ' +
      'one claim. Skip opinions, stylistic statements, and common-knowledge filler. For each, assign a verdict:',
    '   - "supported": a provided snippet directly corroborates the claim.',
    '   - "contradicted": a provided snippet directly conflicts with the claim. Put the conflicting source_url ' +
      'in evidence_url and explain the conflict in note.',
    '   - "unsupported": no provided snippet covers the claim. This means "not in this research", NOT "false" — ' +
      'a true claim the snippets never touched lands here. Use null as evidence_url.',
    '2. internal_contradictions: pairs of article statements that cannot both be true as written (e.g. a "global" ' +
      'unlock claim vs a catalogued list of regional unlock windows). Empty array if none.',
    '3. misrepresentations: places where the article attributes something to a source whose snippet says ' +
      'something different (including a headline/claim contradiction — flag what the source actually says). ' +
      'Empty array if none. Do not pad: only flag when the snippet text genuinely conflicts with the article text.',
    '',
    'Required JSON shape:',
    '{"verdicts": [{"claim": "", "verdict": "supported|contradicted|unsupported", "evidence_url": null, ' +
      '"note": ""}], "internal_contradictions": [{"claim_a": "", "claim_b": "", "explanation": ""}], ' +
      '"misrepresentations": [{"source_url": "", "article_says": "", "source_says": ""}]}',
  ].join('\n');
}

/**
 * Unsupported claims are expected on every real draft (snippets are
 * short), so they only warn past this count — below it they're noise.
 * Contradicted claims, internal contradictions, and misrepresentations
 * always warn: they are the high-signal classes this pass exists for.
 */
const UNSUPPORTED_WARN_THRESHOLD = 5;
const MAX_LISTED = 3;

/**
 * Renders the report-only fact-check warning, or null when the
 * verification is clean enough to stay silent.
 */
export function buildFactCheckWarning(result: ClaimVerificationResult): string | null {
  const contradicted = result.verdicts.filter((v) => v.verdict === 'contradicted');
  const unsupported = result.verdicts.filter((v) => v.verdict === 'unsupported');
  const parts: string[] = [];
  if (contradicted.length > 0) {
    const shown = contradicted
      .slice(0, MAX_LISTED)
      .map((v) => `"${v.claim}"${v.evidenceUrl ? ` (vs ${v.evidenceUrl})` : ''}${v.note ? ` — ${v.note}` : ''}`)
      .join('; ');
    const more = contradicted.length > MAX_LISTED ? ` (+${contradicted.length - MAX_LISTED} more)` : '';
    parts.push(`${contradicted.length} claim(s) CONTRADICTED by the article's own research: ${shown}${more}`);
  }
  if (result.internalContradictions.length > 0) {
    const shown = result.internalContradictions
      .slice(0, MAX_LISTED)
      .map((c) => c.explanation || `"${c.claimA}" vs "${c.claimB}"`)
      .join('; ');
    const more =
      result.internalContradictions.length > MAX_LISTED
        ? ` (+${result.internalContradictions.length - MAX_LISTED} more)`
        : '';
    parts.push(
      `${result.internalContradictions.length} internal contradiction(s) (article argues with itself): ${shown}${more}`,
    );
  }
  if (result.misrepresentations.length > 0) {
    const shown = result.misrepresentations
      .slice(0, MAX_LISTED)
      .map((m) => `${m.sourceUrl} — article says "${m.articleSays}", source says "${m.sourceSays}"`)
      .join('; ');
    const more =
      result.misrepresentations.length > MAX_LISTED
        ? ` (+${result.misrepresentations.length - MAX_LISTED} more)`
        : '';
    parts.push(`${result.misrepresentations.length} source(s) misrepresented: ${shown}${more}`);
  }
  if (unsupported.length >= UNSUPPORTED_WARN_THRESHOLD) {
    parts.push(
      `${unsupported.length} claim(s) not covered by any retrieved snippet (verify before shipping if load-bearing)`,
    );
  }
  if (parts.length === 0) return null;
  return `Fact-check pass (LLM, report-only): ${parts.join('; ')}.`;
}

/**
 * Targeted, bounded, model-facing rewrite feedback built from the FAILED
 * per-claim verdicts only (contradicted/unsupported). Instructs the
 * reviser to fix exactly the listed claims — correct or remove — and
 * leave everything else untouched: a fact-check pass must not become a
 * license to rewrite the whole article. Returns null when nothing failed
 * (nothing to inject; the rewrite keeps its original feedback).
 */
export function buildClaimRevisionFeedback(verdicts: readonly ClaimVerdictEntry[]): string | null {
  const failed = verdicts.filter((v) => v.verdict === 'contradicted' || v.verdict === 'unsupported');
  if (failed.length === 0) return null;
  const lines = [
    `FACT-CHECK (independent verifier): ${failed.length} claim(s) in the current draft failed against its own retrieved research.`,
    'Fix EXACTLY the claims listed below — correct each one to match the cited evidence, or remove it if no evidence supports it. Do not touch any other sentence, fact, or passage of the article.',
  ];
  for (const v of failed.slice(0, MAX_CLAIMS)) {
    const where = v.evidenceUrl ? ` — see ${v.evidenceUrl}` : '';
    const note = v.note ? ` (${v.note})` : '';
    lines.push(`- [${v.verdict}] "${v.claim}"${where}${note}`);
  }
  if (failed.length > MAX_CLAIMS) {
    lines.push(`- …and ${failed.length - MAX_CLAIMS} more failed claim(s).`);
  }
  return lines.join('\n');
}
