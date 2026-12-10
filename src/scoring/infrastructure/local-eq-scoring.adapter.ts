import { Inject, Injectable, Optional } from '@nestjs/common';
import { currentClientContext } from '../../client-configs/domain/client-context';
import { AppConfigService } from '../../config/app-config.service';
import { LLM_PORT, type LlmPort } from '../../drafting/domain/ports/llm.port';
import type { CadenceTargets } from '../domain/cadence-targets';
import { computeMechanicalMetrics, computePassBar } from '../domain/mechanical-metrics';
import { buildArticleScore } from '../domain/category-weights';
import { GetWriterCategoryWeightsUseCase } from '../application/use-cases/get-writer-category-weights.use-case';
import type { ArticleScore, MetricResult, ScorableArticle, ScoringPort, SeoScoringContext } from '../domain/ports/scoring.port';
import { computeSeoMetrics } from '../domain/seo-metrics';

/**
 * PoC-stage ScoringPort implementation: 15 operator-visible metrics computed locally
 * (mechanical-metrics.ts, zero LLM cost), 6 answered by one combined
 * LLM-judge call (LlmPort.judgeArticle). See scoring.port.ts's doc
 * comment: any other scoring engine would plug in behind the same port.
 *
 * The 21 named metrics = 15 operator-visible + 1 internal cv signal
 * (paragraph_balance_cv, consumed only by the cadence pass-bar gate;
 * see mechanical-metrics.ts) + 5 LLM-judged. The LLM judge returns
 * 5 of the 6 LLM-judged metrics; the 6th (unsupported_citation_penalty)
 * shares a judge slot with unsupported_statistic_penalty.
 */
@Injectable()
export class LocalEqScoringAdapter implements ScoringPort {
  constructor(
    @Inject(LLM_PORT) private readonly llm: LlmPort,
    private readonly getWriterWeights: GetWriterCategoryWeightsUseCase,
    @Optional() private readonly config?: AppConfigService,
  ) {}

  /**
   * Which blog's writer weights apply: the client the scoring runs for (a
   * draft attempt runs inside runAsClient), else the CLI's CALLIOPE_BLOG_ID.
   * Writer weights are per blog, so this is what keeps one tenant's
   * feedback-derived weights from scoring another tenant's same-named writer.
   */
  private weightsBlogId(): string | null {
    return currentClientContext()?.blogUuid ?? this.config?.calliope.defaultBlogId ?? null;
  }

  async scoreArticle(
    article: ScorableArticle,
    writerSlug?: string,
    options?: { cadence?: CadenceTargets | null; seo?: SeoScoringContext | null },
  ): Promise<ArticleScore> {
    const mechanical = computeMechanicalMetrics(article, options?.cadence);
    // Mechanism A: deterministic SEO coverage metrics, present only when the
    // scoring run carries a target query. Returns [] otherwise — the metric
    // set is then exactly the pre-Mechanism-A 21.
    const seoMetrics = computeSeoMetrics(article, options?.seo ?? null);
    // judged's 5 scores are already guaranteed within [0, 100] here — enforced by
    // llm-judge-schema.ts's `z.number().min(0).max(100)` on the raw LLM response,
    // with a corrective reprompt on failure. No second clamp needed at this layer.
    const judged = await this.llm.judgeArticle(article);

    const llmJudgedMetrics: MetricResult[] = [
      { name: 'numeric_consistency_score', category: 'ACCURACY', rawValue: judged.numericConsistency.score, normalizedScore: judged.numericConsistency.score },
      { name: 'headline_body_alignment', category: 'STRUCTURE_FLOW', rawValue: judged.headlineBodyAlignment.score, normalizedScore: judged.headlineBodyAlignment.score },
      { name: 'unsupported_statistic_penalty', category: 'SOURCES_EVIDENCE', rawValue: judged.unsupportedStatistics.score, normalizedScore: judged.unsupportedStatistics.score },
      { name: 'unsupported_citation_penalty', category: 'SOURCES_EVIDENCE', rawValue: judged.unsupportedCitations.score, normalizedScore: judged.unsupportedCitations.score },
      { name: 'title_quality_score', category: 'EDITORIAL', rawValue: judged.titleQuality.score, normalizedScore: judged.titleQuality.score },
      { name: 'excerpt_quality_score', category: 'EDITORIAL', rawValue: judged.excerptQuality.score, normalizedScore: judged.excerptQuality.score },
    ];

    // Omitting writerSlug (e.g. site-threshold calibration) always
    // uses the equal-weight default — see ScoringPort's doc comment.
    const weights = writerSlug ? await this.getWriterWeights.execute(this.weightsBlogId(), writerSlug) : undefined;

    // Hard cadence pass-bar (Ticket 3) — runs against the 3 mechanical
    // metrics that define AI voice cadence (paragraph_balance_cv,
    // average_sentence_length, average_paragraph_length). When the bar
    // Sentinel review NIT: pass the same UNION to computePassBar that
    // we pass to buildArticleScore. Previously we passed only `mechanical`
    // because CADENCE_PASS_BAR_METRICS was mechanical-only — but that
    // asymmetry was load-bearing and undocumented. If a future pass-bar
    // rule is LLM-judged, computePassBar(mechanical) would have reported
    // it as missingMetrics and silently disabled that rule. Now the
    // contract is uniform: every metric (mechanical OR LLM-judged)
    // reaches computePassBar and either passes or fails. If the bar
    // fails, buildArticleScore clamps overallScore to 0 and surfaces the
    // specific failure reasons — the rewrite loop (Ticket 5) and the
    // operator dashboard (Ticket 6) both consume passBarResult.
    const allMetrics = [...mechanical, ...seoMetrics, ...llmJudgedMetrics];
    const passBarResult = computePassBar(allMetrics, options?.cadence);
    return buildArticleScore(allMetrics, judged.usage, weights, passBarResult);
  }
}