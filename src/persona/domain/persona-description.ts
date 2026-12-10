import type { StyleVector } from '../../eq-ce/style-vector';

/**
 * Translates a raw StyleVector into a natural-language persona brief.
 * An LLM drafting prompt needs "writes short, punchy sentences; rarely
 * hedges claims" — not a raw 18-number array.
 *
 * Deliberately rule-based and deterministic, not an LLM summarization
 * call: testable with plain assertions, and doesn't add another LLM
 * round-trip's cost/latency/nondeterminism just to describe a vector.
 *
 * The thresholds below are provisional, reasoned judgment calls — NOT
 * derived from a large cross-site corpus the way EQ-CE-10's z-score
 * normalization is population-derived. There is no population to
 * normalize against for a single standalone writer lookup (see
 * writer-persona.vo.ts's doc comment). Revisit these once this has run
 * against more than one site's writers and real feedback on drafted
 * output is available.
 */
export function describeStyleVector(v: StyleVector): string {
  const observations: string[] = [];

  const avgSentenceWords = v.meanSentenceLength * 50;
  if (avgSentenceWords < 12) {
    observations.push('writes short, punchy sentences');
  } else if (avgSentenceWords > 20) {
    observations.push('writes longer, more complex sentences');
  } else {
    observations.push('writes medium-length sentences');
  }

  const avgParagraphWords = v.meanParagraphLength * 200;
  if (avgParagraphWords < 40) {
    observations.push('with short paragraphs');
  } else if (avgParagraphWords > 100) {
    observations.push('with longer, denser paragraphs');
  }

  if (v.contractionRate > 0.15) {
    observations.push('uses contractions frequently (a casual, conversational register)');
  } else if (v.contractionRate < 0.03) {
    observations.push('rarely uses contractions (a more formal register)');
  }

  if (v.questionDensity > 0.03) {
    observations.push('asks rhetorical questions often');
  }
  if (v.exclamationDensity > 0.02) {
    observations.push('uses exclamation points liberally');
  }
  if (v.emDashDensity > 0.015) {
    observations.push('favors em-dashes for asides and digressions');
  }
  if (v.parentheticalDensity > 0.02) {
    observations.push('uses parenthetical asides regularly');
  }

  if (v.hedgingDensity > 0.03) {
    observations.push('hedges claims often ("allegedly", "reportedly")');
  } else if (v.hedgingDensity < 0.005) {
    observations.push('states claims directly, with little hedging');
  }

  if (v.attributionDensity > 0.3) {
    observations.push('attributes claims to sources frequently');
  }

  if (v.superlativeDensity > 0.06) {
    observations.push('leans on superlatives ("biggest", "most") for emphasis');
  }

  if (v.numberDensity > 0.25) {
    observations.push('cites specific numbers and statistics often');
  }

  if (v.typeTokenRatio > 0.55) {
    observations.push('uses a notably varied vocabulary');
  } else if (v.typeTokenRatio < 0.4) {
    observations.push('reuses a more limited, repetitive vocabulary');
  }

  if (v.passiveVoiceMarkers > 0.2) {
    observations.push('uses passive constructions relatively often');
  }

  if (observations.length === 0) {
    return 'No distinctive stylistic markers stood out from this sample relative to typical prose.';
  }
  return capitalize(observations.join('; ')) + '.';
}

function capitalize(s: string): string {
  return s.length === 0 ? s : s[0].toUpperCase() + s.slice(1);
}
