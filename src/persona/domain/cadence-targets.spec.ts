import { cadenceTargetsFor } from './cadence-targets';

const vector = (sentence: number, paragraph: number) => ({ meanSentenceLength: sentence, meanParagraphLength: paragraph }) as never;

describe('cadenceTargetsFor', () => {
  it('reads sentence and paragraph lengths in words from the writer\'s own article vectors', () => {
    const targets = cadenceTargetsFor({ articleVectors: [0.28, 0.3, 0.26, 0.32, 0.29].map((s) => vector(s, 0.15)) })!;
    expect(targets.sentence.mean).toBeCloseTo(14.5, 0); // 0.29 * 50
    expect(targets.paragraph.mean).toBeCloseTo(30, 0); // 0.15 * 200
  });

  it('is null without enough articles, or without a persona', () => {
    expect(cadenceTargetsFor({ articleVectors: [vector(0.3, 0.15)] })).toBeNull();
    expect(cadenceTargetsFor(null)).toBeNull();
    expect(cadenceTargetsFor({} as never)).toBeNull();
  });
});
