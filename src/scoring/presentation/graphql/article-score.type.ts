import { Field, Float, ObjectType } from '@nestjs/graphql';
import { MetricResultType } from './metric-result.type';
import { TokenUsageType } from '../../../drafting/presentation/graphql/token-usage.type';

@ObjectType({ description: 'The 6 EQ category scores (0-100 each), equal-weighted regardless of how many metrics each category holds.' })
export class CategoryScoresType {
  @Field(() => Float)
  ACCURACY!: number;

  @Field(() => Float)
  CLARITY_READABILITY!: number;

  @Field(() => Float)
  STRUCTURE_FLOW!: number;

  @Field(() => Float)
  SOURCES_EVIDENCE!: number;

  @Field(() => Float)
  EDITORIAL!: number;

  @Field(() => Float)
  SEO!: number;
}

/**
 * One cadence pass-bar rule violation (Ticket 3+6). The dashboard uses
 * `metric` to render the failing rule name, `observedValue` to show
 * how far off the draft was, and `reason` as the human-readable
 * explanation. The reason text is the same one the rewrite loop
 * surfaces to the LLM (Ticket 5) — single source of truth so the
 * operator and the model see identical wording.
 */
@ObjectType({ description: 'One cadence pass-bar rule violation with its observed value and human-readable reason.' })
export class PassBarFailureType {
  @Field({ description: 'The MetricResultType.name of the rule that failed, e.g. "paragraph_balance_cv".' })
  metric!: string;

  @Field({ description: 'The rawValue of the failing metric, so the caller can show by HOW MUCH the draft is off.' })
  observedValue!: number;

  @Field({ description: 'Actionable explanation of the rule and how to fix it — same text the rewrite loop tells the LLM (Ticket 5).' })
  reason!: string;
}

@ObjectType({ description: 'Hard cadence pass-bar verdict (Ticket 3 + Sentinel review). pass=true means overallScore is real; pass=false means overallScore is clamped to 0 and failures lists every violated rule. missingMetrics (Sentinel fix) lists pass-bar rules that were not present in the input — non-empty means the gate was SILENTLY DISABLED for those rules; investigate before shipping.' })
export class PassBarResultType {
  @Field({ description: 'true if the article cleared every cadence pass-bar rule. false if any rule failed.' })
  pass!: boolean;

  // Match the domain shape (readonly PassBarFailure[]) so the GraphQL
  // adapter can pass the domain value through directly. The NestJS
  // GraphQL runtime accepts readonly arrays — it only mutates the
  // shape at serialization time.
  @Field(() => [PassBarFailureType], { description: 'Every cadence rule violated. Empty when pass=true.' })
  failures!: readonly PassBarFailureType[];

  @Field(() => [String], { description: 'Pass-bar rule names that were NOT present in the metrics input. Empty when all required rules were evaluated. Non-empty means the gate was silently disabled for those rules (Sentinel review fix).' })
  missingMetrics!: readonly string[];
}

@ObjectType({ description: "An article's full EQ score: the 18 individual metrics, rolled up into 6 category scores, rolled up into one overall score." })
export class ArticleScoreType {
  @Field(() => Float, { description: 'Mean of the 6 category scores, 0-100. Clamped to 0 when passBarResult.pass is false (a draft with AI-voice uniform paragraphs is not shippable regardless of category scores).' })
  overallScore!: number;

  @Field(() => CategoryScoresType)
  categoryScores!: CategoryScoresType;

  @Field(() => [MetricResultType], { description: 'All 18 individual metrics, kept alongside the roll-up for transparency into what produced the composite score.' })
  metrics!: MetricResultType[];

  @Field(() => TokenUsageType, { description: 'Real token usage from the judgeArticle call this score required.' })
  usage!: TokenUsageType;

  @Field(() => PassBarResultType, { description: 'Hard cadence pass-bar verdict (Ticket 3). When pass=false, overallScore is 0 and failures lists every rule violated — surfaced so the caller sees WHY the draft failed, not just that it did.' })
  passBarResult!: PassBarResultType;
}
