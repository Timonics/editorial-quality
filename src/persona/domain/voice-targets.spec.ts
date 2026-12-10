import { computeVoiceTargets } from './voice-targets';
import { averageVectorsRobust, MIN_VECTORS_FOR_TRIMMED_MEAN } from '../../eq-ce/style-vector';
import type { Article } from '../../eq-ce/style-vector';

function article(body: string): Article {
  return { author: 'test-writer', body };
}

// 100 words of plain declarative prose, no discursive markers.
const PLAIN_100 = Array.from({ length: 100 }, (_, i) => `word${i}`).join(' ') + '.';
const PLAIN_200 = `${PLAIN_100} ${Array.from({ length: 100 }, (_, i) => `more${i}`).join(' ')}.`;

describe('computeVoiceTargets', () => {
  it('measures raw units the normalized style vector cannot recover', () => {
    const [t] = [computeVoiceTargets([article(PLAIN_200)])];
    expect(t.avgSentenceWords).toBeGreaterThan(50); // one giant sentence of ~200 words
    expect(t.questionsPer200Words).toBe(0);
    expect(t.emDashesPer200Words).toBe(0);
    expect(t.contractionsPer100Words).toBe(0);
  });

  it('counts questions, em-dashes (incl. entities), and contractions per the shared units', () => {
    const body = "It's done — really done? &mdash; yes. " + PLAIN_200;
    const t = computeVoiceTargets([article(body)]);
    expect(t.contractionsPer100Words).toBeGreaterThan(0); // "It's"
    expect(t.emDashesPer200Words).toBeGreaterThan(0); // literal + &mdash; both count
    expect(t.questionsPer200Words).toBeGreaterThan(0); // "?"
  });

  it('trimmed-mean aggregation: one extreme article does not set the target (>= 5 articles)', () => {
    // 5 articles; one questions every sentence (an outlier), four are plain.
    // Outlier rate: 50 questions / 100 words = 100 per 200 words.
    const outlier = article('what now? '.repeat(50));
    const sample = [article(PLAIN_200), article(PLAIN_200), article(PLAIN_200), article(PLAIN_200), outlier];
    const t = computeVoiceTargets(sample);
    // Plain mean would be 20 questions/200w; trimmed mean drops the outlier tail.
    expect(t.questionsPer200Words).toBeLessThan(1);
  });

  it('plain mean below MIN_VECTORS_FOR_TRIMMED_MEAN — a thin sample is not trimmed', () => {
    // Outlier still has real words (tokenize drops bare '?'), just an extreme rate.
    const outlier = article('what now? '.repeat(50));
    const t = computeVoiceTargets([article(PLAIN_200), outlier]);
    expect(t.questionsPer200Words).toBeGreaterThan(10); // both articles count
  });

  it('empty sample yields zeroed targets', () => {
    const t = computeVoiceTargets([]);
    expect(t.avgSentenceWords).toBe(0);
    expect(t.attributionsPer200Words).toBe(0);
  });
});

describe('averageVectorsRobust', () => {
  const base = Object.fromEntries(
    ['meanSentenceLength', 'sentenceLengthVariance', 'meanParagraphLength', 'sentenceStarterVariety', 'typeTokenRatio',
     'functionWordRatio', 'avgWordLength', 'hapaxRatio', 'contractionRate', 'passiveVoiceMarkers', 'questionDensity',
     'emDashDensity', 'parentheticalDensity', 'exclamationDensity', 'attributionDensity', 'hedgingDensity',
     'superlativeDensity', 'numberDensity'].map((k) => [k, 0.1]),
  );

  function vec(meanSentenceLength: number) {
    return { ...base, meanSentenceLength } as never;
  }

  it('trims one extreme on each tail per feature when the sample allows', () => {
    const vectors = [vec(0.1), vec(0.1), vec(0.1), vec(0.1), vec(0.9)];
    const avg = averageVectorsRobust(vectors);
    // Plain mean = 0.26; trimmed drops the 0.9 outlier → 0.1.
    expect(avg.meanSentenceLength).toBeCloseTo(0.1, 5);
  });

  it('falls back to the plain mean when the sample is < MIN_VECTORS_FOR_TRIMMED_MEAN', () => {
    const vectors = [vec(0.1), vec(0.9)];
    const avg = averageVectorsRobust(vectors);
    expect(avg.meanSentenceLength).toBeCloseTo(0.5, 5);
  });

  it('empty input returns the zero vector', () => {
    expect(averageVectorsRobust([]).meanSentenceLength).toBe(0);
  });

  it('exports a sane trim threshold', () => {
    expect(MIN_VECTORS_FOR_TRIMMED_MEAN).toBe(5);
  });
});
