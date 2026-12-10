import { Field, Float, ObjectType } from '@nestjs/graphql';

/**
 * The 18 raw (un-normalized) style features computed from a writer's
 * sampled article corpus. See src/eq-ce/style-vector.ts for the full
 * extraction methodology and src/eq-ce/distance.ts for how these are
 * used in the separate population-wide EQ-CE-10 collapse check — this
 * type carries the same numbers for a single standalone writer lookup.
 */
@ObjectType({ description: "The 18 raw style features computed from a writer's sampled articles." })
export class StyleVectorType {
  @Field(() => Float, { description: 'Mean words per sentence, scaled by 1/50.' })
  meanSentenceLength!: number;

  @Field(() => Float, { description: 'Standard deviation of sentence length, scaled by 1/20.' })
  sentenceLengthVariance!: number;

  @Field(() => Float, { description: 'Mean words per paragraph, scaled by 1/200.' })
  meanParagraphLength!: number;

  @Field(() => Float, { description: 'Entropy of how sentences begin, normalized to [0,1] (higher = more varied openings).' })
  sentenceStarterVariety!: number;

  @Field(() => Float, { description: 'Unique words / total words in the sample (vocabulary breadth).' })
  typeTokenRatio!: number;

  @Field(() => Float, { description: 'Function words (the, of, and...) / total words.' })
  functionWordRatio!: number;

  @Field(() => Float, { description: 'Mean characters per word, scaled by 1/10 (register/formality).' })
  avgWordLength!: number;

  @Field(() => Float, { description: 'Words used exactly once / total words (vocabulary richness, distinct from typeTokenRatio).' })
  hapaxRatio!: number;

  @Field(() => Float, { description: 'Contractions ("it\'s", "don\'t") per sentence.' })
  contractionRate!: number;

  @Field(() => Float, { description: 'Passive-voice heuristic matches per sentence (surface-pattern, not true grammatical detection).' })
  passiveVoiceMarkers!: number;

  @Field(() => Float, { description: 'Question marks per sentence.' })
  questionDensity!: number;

  @Field(() => Float, { description: 'Em-dashes per sentence.' })
  emDashDensity!: number;

  @Field(() => Float, { description: 'Parenthetical asides per sentence.' })
  parentheticalDensity!: number;

  @Field(() => Float, { description: 'Exclamation marks per sentence.' })
  exclamationDensity!: number;

  @Field(() => Float, { description: 'Reporting verbs ("said", "told", "according to") per sentence.' })
  attributionDensity!: number;

  @Field(() => Float, { description: 'Hedging language ("allegedly", "reportedly", "apparently") per sentence.' })
  hedgingDensity!: number;

  @Field(() => Float, { description: 'Superlatives ("biggest", "most X") per sentence.' })
  superlativeDensity!: number;

  @Field(() => Float, { description: 'Numeral sequences (ages, dates, statistics) per sentence.' })
  numberDensity!: number;
}
