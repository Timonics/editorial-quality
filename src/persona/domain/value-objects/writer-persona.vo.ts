import type { StyleVector } from '../../../eq-ce/style-vector';
import type { CorpusSource } from '../../../eq-ce/crawler-corpus';
import type { VoiceTargets } from '../voice-targets';

/**
 * How firmly the persona's numbers can be trusted, derived from the
 * FILTERED sample size it was computed from (not the raw count):
 *   high   — >= 15 articles: the style vector, targets, and drift
 *            baseline are all meaningfully sampled.
 *   medium — 8..14: usable, but one unusual cluster of pieces can still
 *            move the averages.
 *   low    — < 8 (floors guarantee >= MIN_POSTS_FOR_PERSONA): real but
 *            thin — treat per-writer targets as directional.
 * Bands are provisional judgment calls, same status as the description
 * thresholds in persona-description.ts — recalibrate once real drafts
 * have been drift-checked against them.
 */
export type PersonaConfidence = 'high' | 'medium' | 'low';

export function personaConfidenceFor(articleCount: number): PersonaConfidence {
  if (articleCount >= 15) return 'high';
  if (articleCount >= 8) return 'medium';
  return 'low';
}

/**
 * A single writer's persona: their raw (un-normalized — there is no
 * population to normalize against for a standalone lookup, unlike
 * EQ-CE-10's pairwise collapse check) 18-feature style vector, plus a
 * natural-language description of it for use in an LLM drafting prompt.
 */
export interface WriterPersona {
  readonly writerSlug: string;
  readonly writerName: string | null;
  readonly articleCount: number;
  readonly styleVector: StyleVector;
  readonly description: string;
  /**
   * The per-article vectors `styleVector` was averaged from — kept
   * around (not just the mean) so voice-match.ts can measure how much
   * this writer's OWN articles naturally vary on each feature, and
   * judge a draft against that real variance instead of an arbitrary
   * fixed threshold. Same order as sampled, no other guarantee.
   */
  readonly articleVectors: StyleVector[];
  /**
   * Em-dash density from the writer's sampled corpus, expressed as
   * em-dashes per 200 words. Computed by GetWriterPersonaUseCase
   * alongside the style vector (Ticket 4). When the corpus is too
   * small to compute this reliably, falls back to the
   * DEFAULT_EM_DASH_DENSITY_PER_200_WORDS constant from drafting-prompts.
   *
   * Consumed by buildCadenceRulesBlock(density) to scale the em-dash
   * cap in buildSystemPrompt per-writer instead of the flat 2 cap.
   */
  readonly emDashDensityPer200Words: number;
  /**
   * The writer's measured voice targets in RAW units (words per sentence,
   * questions per 200 words, ...) — see voice-targets.ts for why the
   * normalized StyleVector can't serve this. Rendered into the drafting
   * prompt as the MEASURED VOICE TARGETS block so the model aims at this
   * writer's real numbers, not at prose paraphrase alone.
   */
  readonly voiceTargets: VoiceTargets;
  /**
   * How firmly the persona's numbers can be trusted, from the filtered
   * sample size (personaConfidenceFor). Exposed on the dashboard and the
   * GraphQL type so a thin persona is visible, not silently treated as
   * equal to a well-sampled one.
   */
  readonly confidence: PersonaConfidence;
  /**
   * Average outbound external links per article across the writer's
   * corpus — a citation-habit signal, computed alongside the style
   * vector. `null` when the corpus can't support a trustworthy number
   * (too few articles, or a corpus written before the signal existed) —
   * callers must treat null as "unknown", not "never links".
   *
   * SOFT signal by design: it renders into the drafting prompt as
   * "this writer averages ~N external links" — a tendency to honor, NOT
   * a quota or pass-bar. An article with fewer links (or none) is always
   * acceptable when the writing doesn't call for them; forcing a link
   * count would produce worse prose than ignoring the number.
   */
  readonly externalLinksPerArticle: number | null;
  /**
   * Which corpus source the persona was built from. `'crawler'` means
   * the operator pre-seeded this writer via the Crawl Author Corpus
   * dashboard tile; `'calliope'` means we fell back to live Calliope posts.
   * `'mixed'` is impossible by construction — the loader picks one and
   * uses only that one (see crawler-corpus.ts doc comment).
   *
   * Surfaced on the dashboard so the operator can always see which
   * source fired for a given draft. If it's wrong, the fix is `rm`
   * the crawler file — see crawler-corpus.ts.
   */
  readonly corpusSource: CorpusSource;
  /**
   * When `corpusSource === 'crawler'`, the crawl metadata (source site,
   * original author URL, when the crawl ran). `null` for Calliope-sourced
   * personas — there's no analogous "when did we last look at this" for
   * Calliope (it's always live).
   */
  readonly crawlerMetadata: {
    readonly site: string;
    readonly authorUrl: string;
    readonly crawledAt: string;
  } | null;
}
