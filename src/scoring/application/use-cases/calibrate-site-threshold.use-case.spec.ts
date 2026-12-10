/* eslint-disable @typescript-eslint/unbound-method -- well-known false positive: expect(mock.method).toHaveBeenCalled() references the method without calling it, which this rule can't distinguish from a real unbound-`this` bug on a jest mock. */
import { CalibrateSiteThresholdUseCase } from './calibrate-site-threshold.use-case';
import * as thresholdStore from '../../infrastructure/site-threshold-store';
import { percentile } from '../../domain/percentile';
import { ALL_CATEGORIES } from '../../domain/category-weights';
import type { WriterDirectoryPort, WriterDirectorySampleArticle } from '../../../writer-directory/domain/ports/writer-directory.port';
import type { ArticleScore, ScoringPort } from '../../domain/ports/scoring.port';
import type { PinoLogger } from 'nestjs-pino';

// persistSiteThreshold is always mocked — no real file I/O in a unit test
// (same lesson as the recalibrate-writer-weights spec: an un-mocked write
// silently pollutes a real ~/.eq-ce/ file).

function fakeLogger(): PinoLogger {
  const fake: Pick<PinoLogger, 'setContext' | 'info' | 'warn' | 'error' | 'debug'> = {
    setContext: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  return fake as unknown as PinoLogger;
}

function sampleArticle(uuid: string, withContent = true): WriterDirectorySampleArticle {
  return {
    uuid,
    title: `Article ${uuid}`,
    excerpt: 'excerpt',
    content: withContent ? `<p>Real body content for ${uuid} with <a href="https://example.com/${uuid}">a source</a>.</p>` : '',
    tags: [],
    publishedAt: '2026-09-01T00:00:00.000Z',
  };
}

/** Deterministic score per article index — overall and every category share the value so both expected thresholds are the same percentile computation. */
function scoreOf(value: number): ArticleScore {
  return {
    overallScore: value,
    categoryScores: Object.fromEntries(ALL_CATEGORIES.map((c) => [c, value])) as ArticleScore['categoryScores'],
    metrics: [],
    usage: { inputTokens: 0, outputTokens: 0 },
    passBarResult: { pass: true, failures: [], missingMetrics: [] },
  };
}

function buildUseCase(articles: WriterDirectorySampleArticle[], scores: ArticleScore[]) {
  const directory: Pick<WriterDirectoryPort, 'listRecentArticlesSiteWide'> = {
    listRecentArticlesSiteWide: jest.fn().mockResolvedValue(articles),
  };
  let callIndex = 0;
  const scoring: Pick<ScoringPort, 'scoreArticle'> = {
    scoreArticle: jest.fn().mockImplementation(() => Promise.resolve(scores[Math.min(callIndex++, scores.length - 1)])),
  };
  const logger = fakeLogger();
  const useCase = new CalibrateSiteThresholdUseCase(
    directory as unknown as WriterDirectoryPort,
    scoring,
    logger,
  );
  return { useCase, logger, scoring: scoring as { scoreArticle: jest.Mock } };
}

describe('CalibrateSiteThresholdUseCase small-sample provision', () => {
  let persistSpy: jest.SpyInstance;

  beforeEach(() => {
    persistSpy = jest.spyOn(thresholdStore, 'persistSiteThreshold').mockResolvedValue(undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('calibrates from 5-14 usable articles but flags the threshold lowConfidence and warns', async () => {
    // 10 usable articles, scored 10..100 in sample order — the persisted bar
    // must be the SAME 25th-percentile bar a full sample gets, just flagged.
    const usableCount = 10;
    const articles = Array.from({ length: usableCount }, (_, i) => sampleArticle(`a${i}`));
    const scores = Array.from({ length: usableCount }, (_, i) => scoreOf((i + 1) * 10));
    const { useCase, logger } = buildUseCase(articles, scores);

    const threshold = await useCase.execute('pilot.example');

    const values = scores.map((s) => s.overallScore);
    const expected = percentile(values, 25);
    expect(threshold.overallThreshold).toBe(expected);
    for (const category of ALL_CATEGORIES) {
      expect(threshold.categoryFloors[category]).toBe(expected);
    }
    expect(threshold.sampleSize).toBe(usableCount);
    expect(threshold.lowConfidence).toBe(true);
    expect(persistSpy).toHaveBeenCalledWith(expect.objectContaining({ lowConfidence: true, sampleSize: usableCount }));
    expect(jest.mocked(logger.warn)).toHaveBeenCalledWith(
      { site: 'pilot.example', sampleSize: usableCount },
      expect.stringContaining('small sample'),
    );
  });

  it('marks the floor at exactly 5 usable articles (smallest computable sample)', async () => {
    const articles = Array.from({ length: 5 }, (_, i) => sampleArticle(`a${i}`));
    const scores = [scoreOf(40), scoreOf(50), scoreOf(60), scoreOf(70), scoreOf(80)];
    const { useCase } = buildUseCase(articles, scores);

    const threshold = await useCase.execute('pilot.example');

    expect(threshold.overallThreshold).toBe(percentile([40, 50, 60, 70, 80], 25));
    expect(threshold.sampleSize).toBe(5);
    expect(threshold.lowConfidence).toBe(true);
  });

  it('refuses below 5 usable articles — a percentile bar is meaningless there', async () => {
    // 6 sampled, only 3 with real content — the usable-content filter is what counts.
    const articles = [
      sampleArticle('a0'),
      sampleArticle('a1'),
      sampleArticle('a2'),
      sampleArticle('a3', false),
      sampleArticle('a4', false),
      sampleArticle('a5', false),
    ];
    const { useCase, scoring } = buildUseCase(articles, [scoreOf(50)]);

    await expect(useCase.execute('pilot.example')).rejects.toThrow(/need >= 5 usable articles/);
    await expect(useCase.execute('pilot.example')).rejects.toThrow(/seed posts/);
    expect(scoring.scoreArticle).not.toHaveBeenCalled();
    expect(persistSpy).not.toHaveBeenCalled();
  });

  it('refuses when scoring failures drop the successful count below 5', async () => {
    const articles = Array.from({ length: 6 }, (_, i) => sampleArticle(`a${i}`));
    const directory = {
      listRecentArticlesSiteWide: jest.fn().mockResolvedValue(articles),
    };
    const scoring: Pick<ScoringPort, 'scoreArticle'> = {
      scoreArticle: jest
        .fn()
        .mockResolvedValueOnce(scoreOf(50))
        .mockResolvedValueOnce(scoreOf(60))
        .mockRejectedValue(new Error('judge unavailable'))
        .mockRejectedValue(new Error('judge unavailable'))
        .mockRejectedValue(new Error('judge unavailable'))
        .mockResolvedValueOnce(scoreOf(70)),
    };
    const useCase = new CalibrateSiteThresholdUseCase(
      directory as unknown as WriterDirectoryPort,
      scoring,
      fakeLogger(),
    );

    await expect(useCase.execute('pilot.example')).rejects.toThrow(/need >= 5 scored articles/);
    expect(persistSpy).not.toHaveBeenCalled();
  });

  it('calibrates at full confidence from 15+ usable articles (lowConfidence falsy, no small-sample warning)', async () => {
    const usableCount = 15;
    const articles = Array.from({ length: usableCount }, (_, i) => sampleArticle(`a${i}`));
    const scores = Array.from({ length: usableCount }, (_, i) => scoreOf(50 + i)); // 50..64
    const { useCase, logger } = buildUseCase(articles, scores);

    const threshold = await useCase.execute('pilot.example');

    expect(threshold.sampleSize).toBe(usableCount);
    expect(threshold.lowConfidence).toBeFalsy();
    expect(threshold.overallThreshold).toBe(percentile(scores.map((s) => s.overallScore), 25));
    expect(persistSpy).toHaveBeenCalledWith(expect.objectContaining({ lowConfidence: false }));
    expect(jest.mocked(logger.warn)).not.toHaveBeenCalledWith(
      { site: 'pilot.example', sampleSize: usableCount },
      expect.stringContaining('small sample'),
    );
  });
});
