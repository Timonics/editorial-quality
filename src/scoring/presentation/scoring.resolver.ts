import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { ModuleRef } from '@nestjs/core';
import { CurrentPrincipal } from '@timonics/auth-guard';
import type { Principal } from '../../auth/principal';
import { assertClientInTenant } from '../../client-configs/application/assert-client';
import { ClientRegistry } from '../../client-configs/application/client-registry.service';
import type { ClientConfigRecord } from '../../client-configs/domain/client-config.types';
import { runAsClient } from '../../client-configs/application/run-as-client';
import { CalibrateSiteThresholdUseCase } from '../application/use-cases/calibrate-site-threshold.use-case';
import { GetSiteThresholdUseCase } from '../application/use-cases/get-site-threshold.use-case';
import { RecalibrateWriterWeightsUseCase } from '../application/use-cases/recalibrate-writer-weights.use-case';
import { DEFAULT_CATEGORY_WEIGHTS } from '../domain/category-weights';
import { CalibrationRunStore } from '../infrastructure/calibration-run.store';
import { loadWriterCategoryWeights } from '../infrastructure/writer-category-weights-store';
import { CalibrationRunType } from './graphql/calibration-run.type';
import { SiteThresholdType } from './graphql/site-threshold.type';
import { WriterCategoryWeightsType } from './graphql/writer-category-weights.type';

@Resolver(() => SiteThresholdType)
export class ScoringResolver {
  constructor(
    private readonly calibrate: CalibrateSiteThresholdUseCase,
    private readonly getThreshold: GetSiteThresholdUseCase,
    private readonly recalibrateWeights: RecalibrateWriterWeightsUseCase,
    private readonly runs: CalibrationRunStore,
    // Lazy lookups (not constructor-injected) keep this module off the
    // ClientConfigsModule import cycle — same reason runAsClient takes a
    // ModuleRef instead of injecting ClientSettings.
    private readonly moduleRef: ModuleRef,
  ) {}

  /**
   * Async calibration: resolves the caller's EQ client (explicit clientKey,
   * else the client whose domain matches `site`), starts scoring in the background
   * and returns a run handle immediately. Poll `thresholdCalibration(runId)`
   * for progress and the streamed log — no more minutes-long synchronous
   * request holding a connection open.
   */
  @Mutation(() => CalibrationRunType, {
    description:
      "Start calibrating a site's EQ quality threshold from a real sample of its own published " +
      'articles. Runs in the background — returns immediately with a run; poll thresholdCalibration(runId) ' +
      'for status, per-article progress, and the live log. The client (one of your organization\'s) is ' +
      'resolved from clientKey, or from the site domain when clientKey is omitted.',
  })
  async startSiteThresholdCalibration(
    @Args('site', { description: 'e.g. "example.com".' }) site: string,
    @CurrentPrincipal() principal: Principal,
    @Args('clientKey', { nullable: true, description: 'EQ client to run as; defaults to the client whose domain matches site.' })
    clientKey?: string,
  ): Promise<CalibrationRunType> {
    const effectiveKey = (await this.requireTenantClient(principal, site, clientKey)).clientKey;
    const run = this.runs.create(site, effectiveKey);
    void this.runInBackground(run.runId, site, effectiveKey);
    return this.runs.get(run.runId) as CalibrationRunType;
  }

  /** The run record for a started calibration, or null once trimmed/unknown or another organization's. */
  @Query(() => CalibrationRunType, { nullable: true })
  async thresholdCalibration(@Args('runId') runId: string, @CurrentPrincipal() principal: Principal): Promise<CalibrationRunType | null> {
    const run = this.runs.get(runId);
    if (!run) return null;
    const own = await this.tenantClientKeys(principal);
    return run.clientKey !== null && own.has(run.clientKey) ? run : null;
  }

  /** Recent calibration runs of the caller's organization, newest first — the "last calibration" view. */
  @Query(() => [CalibrationRunType])
  async calibrationRuns(
    @CurrentPrincipal() principal: Principal,
    @Args('site', { nullable: true }) site?: string,
  ): Promise<CalibrationRunType[]> {
    const own = await this.tenantClientKeys(principal);
    return this.runs.listRecent(site).filter((run) => run.clientKey !== null && own.has(run.clientKey));
  }

  @Mutation(() => SiteThresholdType, {
    description:
      "Calibrate a site's EQ quality threshold from a real sample of its own published articles — an " +
      'overall bar plus a floor per category. Synchronous (scores ~80 real articles inline) — expect this to ' +
      'take a while; prefer startSiteThresholdCalibration for anything interactive. The EQ client is ' +
      "resolved (among your organization's clients) from clientKey, or from the site domain when clientKey is " +
      "omitted, so content reads use that client's own credentials.",
  })
  async calibrateSiteThreshold(
    @Args('site', { description: 'e.g. "example.com".' }) site: string,
    @CurrentPrincipal() principal: Principal,
    @Args('clientKey', { nullable: true, description: 'EQ client to run as; defaults to the client whose domain matches site.' })
    clientKey?: string,
  ): Promise<SiteThresholdType> {
    const effectiveKey = (await this.requireTenantClient(principal, site, clientKey)).clientKey;
    return runAsClient(this.moduleRef, effectiveKey, () => this.calibrate.execute(site));
  }

  @Query(() => SiteThresholdType, {
    nullable: true,
    description: "The persisted threshold for one of your organization's sites, or null if it has never been calibrated.",
  })
  async siteThreshold(@Args('site') site: string, @CurrentPrincipal() principal: Principal): Promise<SiteThresholdType | null> {
    await this.requireTenantClient(principal, site);
    return this.getThreshold.execute(site);
  }

  @Mutation(() => WriterCategoryWeightsType, {
    description:
      "Recalibrate a writer's per-category EQ scoring weights (P5 / EQ-CE-16) from their accumulated editor " +
      "feedback on one of your clients' blogs. Throws if the writer has no feedback there yet.",
  })
  async recalibrateWriterWeights(
    @Args('clientKey', { description: "The client (one of your organization's) whose blog the writer belongs to." }) clientKey: string,
    @Args('writerSlug') writerSlug: string,
    @CurrentPrincipal() principal: Principal,
  ): Promise<WriterCategoryWeightsType> {
    const { blogUuid } = await assertClientInTenant(this.registry(), principal.orgId, clientKey);
    return this.recalibrateWeights.execute(blogUuid, writerSlug);
  }

  @Query(() => WriterCategoryWeightsType, {
    description:
      "A writer's current EQ scoring weights on one of your clients' blogs, with recalibration provenance — equal " +
      'weights and `derivedFromSubmissions: 0` if the writer has never been recalibrated there.',
  })
  async writerCategoryWeights(
    @Args('clientKey', { description: "The client (one of your organization's) whose blog the writer belongs to." }) clientKey: string,
    @Args('writerSlug') writerSlug: string,
    @CurrentPrincipal() principal: Principal,
  ): Promise<WriterCategoryWeightsType> {
    const { blogUuid } = await assertClientInTenant(this.registry(), principal.orgId, clientKey);
    const persisted = await loadWriterCategoryWeights(blogUuid, writerSlug);
    return persisted ?? { blogId: blogUuid, writerSlug, weights: DEFAULT_CATEGORY_WEIGHTS, derivedFromSubmissions: 0, recalibratedAt: '' };
  }

  /** Run one calibration to completion, mirroring every step into the run record. */
  private async runInBackground(runId: string, site: string, clientKey: string | null): Promise<void> {
    const store = this.runs;
    store.log(runId, 'info', `Calibration started for ${site}${clientKey ? ` (client ${clientKey})` : ' (no client — deployment defaults)'}`);
    try {
      const threshold = await runAsClient(this.moduleRef, clientKey ?? undefined, () =>
        this.calibrate.execute(site, {
          log: (level, message) => store.log(runId, level, message),
          articleTotal: (total) => store.setTotal(runId, total),
          articleProcessed: ({ ok }) => store.markProcessed(runId, ok),
        }),
      );
      store.complete(runId, threshold);
      store.log(
        runId,
        'info',
        `Calibration finished: overall bar ${threshold.overallThreshold.toFixed(1)} from ${threshold.sampleSize} scored articles`,
      );
    } catch (error) {
      const message = (error as Error).message;
      store.log(runId, 'error', message);
      store.fail(runId, message);
    }
  }

  /**
   * Which of the CALLER'S clients a site-scoped operation runs as: the
   * explicit clientKey, else the client whose domain matches the site. The
   * exact lookup misses blog hosts that extend the registered domain (blog
   * example.com.cdn-host.net for client domain example.com), so the fallback
   * accepts any client whose domain is a dot-prefix of the site host. Only
   * the caller's organization's clients are considered; no match is a
   * not-found (site thresholds are keyed by site, so an unscoped lookup would
   * let one organization read or overwrite another's).
   */
  private async requireTenantClient(principal: Principal, site: string, clientKey?: string): Promise<ClientConfigRecord> {
    const clients = await this.registry().forTenant(principal.orgId);
    const host = site.trim().toLowerCase();
    const match = clientKey
      ? clients.find((c) => c.clientKey === clientKey)
      : (clients.find((c) => c.domain.toLowerCase() === host) ??
        clients.find((c) => !!c.domain && host.startsWith(`${c.domain.toLowerCase()}.`)));
    if (!match) {
      throw new NotFoundException(
        clientKey ? `Client "${clientKey}" is not configured` : `No client of your organization serves site "${site}"`,
      );
    }
    return match;
  }

  private async tenantClientKeys(principal: Principal): Promise<Set<string>> {
    return new Set((await this.registry().forTenant(principal.orgId)).map((c) => c.clientKey));
  }

  private registry(): ClientRegistry {
    let registry: ClientRegistry | null;
    try {
      registry = this.moduleRef.get(ClientRegistry, { strict: false }) ?? null;
    } catch {
      registry = null;
    }
    // Fail closed: without the registry no tenant check is possible.
    if (!registry) throw new ServiceUnavailableException('Client registry unavailable; cannot check tenancy');
    return registry;
  }
}
