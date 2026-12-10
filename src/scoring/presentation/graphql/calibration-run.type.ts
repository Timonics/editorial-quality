import { Field, Int, ObjectType } from '@nestjs/graphql';
import { SiteThresholdType } from './site-threshold.type';

@ObjectType({ description: 'One timestamped line of a calibration run log.' })
export class CalibrationLogEntryType {
  @Field()
  at!: string;

  @Field()
  level!: string;

  @Field()
  message!: string;
}

@ObjectType({
  description:
    'One threshold-calibration run (started via startSiteThresholdCalibration). Poll ' +
    'thresholdCalibration(runId) while status is RUNNING: processedArticles / totalArticles ' +
    'advance as each sampled article is scored and `log` streams the same lines the process ' +
    'logs. Runs live in process memory — a restart loses them.',
})
export class CalibrationRunType {
  @Field()
  runId!: string;

  @Field()
  site!: string;

  @Field(() => String, { nullable: true, description: 'The EQ client the run resolved (by clientKey arg or site domain), if any.' })
  clientKey!: string | null;

  @Field()
  status!: string;

  @Field()
  startedAt!: string;

  @Field(() => String, { nullable: true })
  finishedAt!: string | null;

  @Field(() => Int)
  totalArticles!: number;

  @Field(() => Int)
  processedArticles!: number;

  @Field(() => Int, { description: 'Sampled articles whose score call failed and were skipped.' })
  failedArticles!: number;

  @Field(() => [CalibrationLogEntryType])
  log!: CalibrationLogEntryType[];

  @Field(() => SiteThresholdType, { nullable: true, description: 'The persisted threshold, once status is COMPLETED.' })
  threshold!: SiteThresholdType | null;

  @Field(() => String, { nullable: true })
  error!: string | null;
}
