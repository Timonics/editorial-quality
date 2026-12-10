import { Field, Float, ObjectType } from '@nestjs/graphql';

@ObjectType({ description: 'One of the 21 EQ metrics — a single named measurement with its raw value and normalized 0-100 score.' })
export class MetricResultType {
  @Field({ description: 'e.g. "average_sentence_length", "title_quality_score".' })
  name!: string;

  @Field({
    description:
      'Which of the 6 EQ scoring categories this metric belongs to: ACCURACY, CLARITY_READABILITY, ' +
      'STRUCTURE_FLOW, SOURCES_EVIDENCE, EDITORIAL, or SEO.',
  })
  category!: string;

  @Field(() => Float, { description: "The metric's raw measured value, before normalization (e.g. actual word count, actual 0-100 LLM-judge score)." })
  rawValue!: number;

  @Field(() => Float, { description: '0-100, higher is always better — including unsupported_statistic_penalty, deliberately kept on the same polarity as every other metric.' })
  normalizedScore!: number;
}
