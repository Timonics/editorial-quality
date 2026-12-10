import { bandAround, type CadenceTargets } from '../../scoring/domain/cadence-targets';
import type { WriterPersona } from './value-objects/writer-persona.vo';

/** Same scales describeStyleVector reads the style vector with. */
const WORDS_PER_SENTENCE_SCALE = 50;
const WORDS_PER_PARAGRAPH_SCALE = 200;

/**
 * The sentence and paragraph lengths this writer's own articles run at, or null when the persona has too few
 * articles to say (the fixed bands then stay in force).
 */
export function cadenceTargetsFor(persona: Pick<WriterPersona, 'articleVectors'> | null | undefined): CadenceTargets | null {
  const vectors = persona?.articleVectors;
  if (!vectors) return null;
  const sentence = bandAround(vectors.map((v) => v.meanSentenceLength * WORDS_PER_SENTENCE_SCALE), 6);
  const paragraph = bandAround(vectors.map((v) => v.meanParagraphLength * WORDS_PER_PARAGRAPH_SCALE), 10);
  return sentence && paragraph ? { sentence, paragraph } : null;
}
