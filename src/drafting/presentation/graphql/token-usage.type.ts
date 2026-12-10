import { Field, Int, ObjectType } from '@nestjs/graphql';

@ObjectType({ description: 'Real token usage, summed across every LLM call a job actually made (draft + judge + every rewrite).' })
export class TokenUsageType {
  @Field(() => Int)
  inputTokens!: number;

  @Field(() => Int)
  outputTokens!: number;
}
