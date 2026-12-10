import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { WRITER_DIRECTORY_PORT, type WriterDirectoryPort } from '../../../writer-directory/domain/ports/writer-directory.port';
import { stripHtml } from '../../../eq-ce/writer-corpus';
import { mapWithConcurrency } from '../../../common/concurrency';
import { SCORING_PORT, type ArticleScore, type ScorableArticle, type ScoringPort } from '../../domain/ports/scoring.port';
import { ALL_CATEGORIES, computeOverallScore } from '../../domain/category-weights';
import { percentile } from '../../domain/percentile';
import type { SiteThreshold } from '../../domain/threshold';
import type { CalibrationProgress } from '../../domain/calibration-run';
import { persistSiteThreshold } from '../../infrastructure/site-threshold-store';

const SAMPLE_SIZE = 80;
/**
 * Below this many usable real articles we refuse to calibrate at all — a
 * percentile bar over fewer articles is meaningless. 5 is the smallest
 * sample a percentile is computable from at all; for a brand-new site the
 * operator should either publish a few seed posts or calibrate once the
 * site has grown.
 */
const MIN_USABLE_SAMPLE = 5;
/**
 * Samples in [MIN_USABLE_SAMPLE, MIN_CONFIDENT_SAMPLE) calibrate but are
 * marked lowConfidence — the bar is noisy and will move. 15 is the
 * trustworthy-bar floor, same statistical-caution philosophy as EQ-CE-10's
 * MIN_WRITERS_FOR_STATISTICAL_CHECK.
 */
const MIN_CONFIDENT_SAMPLE = 15;
/** Scoring ~80 real articles means ~80 real LLM-judge calls — unbounded concurrency would instantly trip free-tier rate limits (confirmed live) and is bad practice against a paid one too. */
const SCORING_CONCURRENCY = 3;
/** "Clear at least as well as 3 out of 4 of this site's own real published articles" — same population-relative philosophy as the rest of this codebase, not a fixed guessed number. Applied to BOTH the overall threshold and each category floor. */
const CALIBRATION_PERCENTILE = 25;

/** Extracts real outbound-link URLs from a real article's HTML content — the honest equivalent of a draft's web-search sources list, so source_count_score isn't artificially zeroed out for every real article just because they were never "drafted" with search citations. */
function extractOutboundLinks(html: string): string[] {
  const links: string[] = [];
  const re = /<a\s[^>]*href=["']([^"']*)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    if (/^https?:\/\//i.test(match[1])) links.push(match[1]);
  }
  return links;
}

function toScorableArticle(a: {
  title: string | null;
  excerpt: string | null;
  content: string | null;
  tags: string[];
}): ScorableArticle {
  const content = a.content ?? '';
  return {
    title: a.title ?? '',
    excerpt: a.excerpt ?? '',
    body: stripHtml(content),
    // Calliope articles carry no meta description field of their own — excerpt is the closest real equivalent.
    metadata: { metaDescription: a.excerpt ?? '', tags: a.tags },
    sources: extractOutboundLinks(content),
  };
}

/**
 * Derives a site's EQ threshold from a real sample of its own
 * published articles — both an overall bar and a floor per category
 * (confirmed with Michael: overall-only lets one badly failing
 * category get averaged away by strong ones elsewhere). See
 * threshold.ts's doc comment for the two-part gate this feeds.
 *
 * Small-sample provision: a fresh site can't meet the 15-article
 * trustworthy floor, so samples of 5-14 usable articles still calibrate
 * but are flagged lowConfidence on the returned threshold — callers
 * must surface that, not treat it as a silent default. Below 5 we
 * refuse outright: a percentile bar over fewer articles is meaningless.
 */
@Injectable()
export class CalibrateSiteThresholdUseCase {
  constructor(
    @Inject(WRITER_DIRECTORY_PORT) private readonly directory: WriterDirectoryPort,
    @Inject(SCORING_PORT) private readonly scoring: ScoringPort,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CalibrateSiteThresholdUseCase.name);
  }

  /**
   * @param progress Optional progress sink — the started-run GraphQL path
   *   (startSiteThresholdCalibration) feeds a CalibrationRunStore so the UI
   *   can poll progress and stream the log; the legacy synchronous path
   *   (calibrateSiteThreshold, the CLI) omits it.
   */
  async execute(site: string, progress: CalibrationProgress = {}): Promise<SiteThreshold> {
    progress.log?.('info', `Sampling up to ${SAMPLE_SIZE} recent published articles from ${site}`);
    const articles = await this.directory.listRecentArticlesSiteWide(SAMPLE_SIZE);
    const usable = articles.filter((a) => a.content && a.content.trim().length > 0);

    progress.log?.('info', `Fetched ${articles.length} articles — ${usable.length} have usable content`);
    progress.articleTotal?.(usable.length);

    if (usable.length < MIN_USABLE_SAMPLE) {
      throw new Error(
        `Only ${usable.length} of ${articles.length} sampled articles had usable content — need >= ` +
          `${MIN_USABLE_SAMPLE} usable articles to calibrate site "${site}" at all; below that a percentile bar is ` +
          'meaningless. For a brand-new site either publish a few seed posts or calibrate once the site has grown.',
      );
    }

    // Best-effort per article: a transient failure on ONE of ~80 real
    // LLM-judge calls shouldn't abort the whole calibration — skip it,
    // log it, and still enforce MIN_USABLE_SAMPLE against whatever
    // genuinely succeeded, rather than losing the whole run to one flaky call.
    let processed = 0;
    const attempts = await mapWithConcurrency(usable, SCORING_CONCURRENCY, async (a) => {
      processed += 1;
      try {
        const score = await this.scoring.scoreArticle(toScorableArticle(a));
        progress.articleProcessed?.({ processed, total: usable.length, uuid: a.uuid, title: a.title, ok: true });
        return score;
      } catch (e) {
        this.logger.warn({ uuid: a.uuid, err: (e as Error).message }, 'Failed to score a sampled article for threshold calibration; skipping it');
        progress.log?.('warn', `Score failed for "${a.title ?? a.uuid}": ${(e as Error).message}`);
        progress.articleProcessed?.({ processed, total: usable.length, uuid: a.uuid, title: a.title, ok: false });
        return null;
      }
    });
    const scores = attempts.filter((s): s is ArticleScore => s !== null);

    if (scores.length < MIN_USABLE_SAMPLE) {
      throw new Error(
        `Only ${scores.length} of ${usable.length} sampled articles scored successfully — need >= ` +
          `${MIN_USABLE_SAMPLE} scored articles to calibrate site "${site}" at all; below that a percentile bar is ` +
          'meaningless. For a brand-new site either publish a few seed posts or calibrate once the site has grown.',
      );
    }

    progress.log?.(
      'info',
      `Scored ${scores.length} of ${usable.length} sampled articles — computing the P${CALIBRATION_PERCENTILE} bar`,
    );
    // The hard cadence pass-bar clamps ArticleScore.overallScore to 0 for any
    // article that fails it (category-weights.ts buildArticleScore) — and real
    // published articles routinely fail it, since their cadence was never tuned
    // to the AI-voice gate. Deriving the bar from those clamped zeros pins it at
    // 0.0 and makes the overall gate meaningless (the category floors below are
    // computed from the never-clamped categoryScores, which is why they showed
    // real values while the overall bar read 0.0). The pass-bar is a separate
    // hard gate enforced at draft time; the bar itself must reflect the site's
    // real quality distribution, so rebuild the UNCLAMPED overall from the
    // category scores. Calibration scores without a writerSlug, so
    // DEFAULT_CATEGORY_WEIGHTS apply on both sides — computeOverallScore's
    // default matches LocalEqScoringAdapter's no-writer path.
    const passBarFailures = scores.filter((s) => !s.passBarResult.pass).length;
    if (passBarFailures > 0) {
      progress.log?.(
        'info',
        `${passBarFailures} of ${scores.length} sampled real articles fail the cadence pass-bar — the overall bar is derived from their unclamped quality (the pass-bar stays a separate hard gate at draft time)`,
      );
    }
    const overallThreshold = percentile(
      scores.map((s) => computeOverallScore(s.categoryScores)),
      CALIBRATION_PERCENTILE,
    );
    const categoryFloors = Object.fromEntries(
      ALL_CATEGORIES.map((category) => [
        category,
        percentile(scores.map((s) => s.categoryScores[category]), CALIBRATION_PERCENTILE),
      ]),
    ) as SiteThreshold['categoryFloors'];

    const lowConfidence = scores.length < MIN_CONFIDENT_SAMPLE;
    if (lowConfidence) {
      this.logger.warn(
        { site, sampleSize: scores.length },
        'Site threshold calibrated from a small sample — the quality bar is noisy and should be re-derived as the site grows',
      );
      progress.log?.('warn', `Small sample (${scores.length} articles) — the bar is noisy; re-calibrate as the site grows`);
    }

    const threshold: SiteThreshold = {
      site,
      overallThreshold,
      categoryFloors,
      sampleSize: scores.length,
      calibratedAt: new Date().toISOString(),
      lowConfidence,
    };

    this.logger.info({ site, overallThreshold, categoryFloors, sampleSize: scores.length }, 'Calibrated site EQ threshold from real published articles');
    progress.log?.(
      'info',
      `Computed bar: overall ${overallThreshold.toFixed(1)} (P${CALIBRATION_PERCENTILE} of ${scores.length} scored articles) — persisting`,
    );
    await persistSiteThreshold(threshold);
    progress.log?.('info', `Threshold for ${site} persisted`);
    return threshold;
  }
}
