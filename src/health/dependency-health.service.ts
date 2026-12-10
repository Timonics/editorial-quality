import { Injectable } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { PrismaService } from '../common/prisma/prisma.service';

export type DependencyStatus = 'Healthy' | 'Unhealthy' | 'NotConfigured';

/** One dependency's state. Deliberately only a name, a status and a latency: this is served without auth, so never URLs or error text. */
export interface DependencyHealth {
  name: string;
  status: DependencyStatus;
  responseTimeMs: number;
}

const PROBE_TIMEOUT_MS = 3000;

/**
 * Cheap reachability checks for what eq-ce depends on (Postgres, SearXNG, Calliope, Cerberus).
 * Only the deployment-wide services: per-client settings (LLM, Cerberus app) belong to each
 * client, not here. Nothing is sent but a plain GET.
 */
@Injectable()
export class DependencyHealthService {
  /**
   * /health/check is unauthenticated, so its result is cached briefly and
   * concurrent requests share one sweep: without this, a monitoring loop or a
   * misconfigured readiness probe fans out outbound fetches (plus a DB
   * round trip) on EVERY request (Sentinel review WARN).
   */
  private static readonly CACHE_TTL_MS = 5_000;

  private cache: { at: number; results: DependencyHealth[] } | null = null;
  private inFlight: Promise<DependencyHealth[]> | null = null;

  constructor(
    private readonly config: AppConfigService,
    private readonly prisma: PrismaService,
  ) {}

  async runAll(): Promise<DependencyHealth[]> {
    const cached = this.cache;
    if (cached && Date.now() - cached.at < DependencyHealthService.CACHE_TTL_MS) {
      return cached.results;
    }
    // Share one sweep between concurrent callers so a slow dependency cannot
    // stack overlapping probe rounds; every caller still awaits the same promise.
    this.inFlight ??= this.sweep().finally(() => {
      this.inFlight = null;
    });
    const results = await this.inFlight;
    this.cache = { at: Date.now(), results };
    return results;
  }

  private async sweep(): Promise<DependencyHealth[]> {
    return Promise.all([
      this.timed('database', () => this.checkDatabase()),
      this.timed('searxng', () => this.probe(this.config.searxng.baseUrl, '/healthz')),
      this.timed('calliope', () => this.probe(this.config.calliope.baseUrl, '/v1/health')),
      this.timed('cerberus', () => this.probe(this.config.cerberus.jwksUrl)),
    ]);
  }

  private async timed(name: string, check: () => Promise<DependencyStatus>): Promise<DependencyHealth> {
    const started = Date.now();
    let status: DependencyStatus;
    try {
      status = await check();
    } catch {
      status = 'Unhealthy';
    }
    return { name, status, responseTimeMs: Date.now() - started };
  }

  private async checkDatabase(): Promise<DependencyStatus> {
    if (!this.config.databaseUrl) return 'NotConfigured';
    await this.prisma.$queryRaw`SELECT 1`;
    return 'Healthy';
  }

  /** Reachable means ANY HTTP answer below 500 (a GraphQL endpoint answers a bare GET with a 4xx); a timeout or 5xx is down. */
  private async probe(baseUrl: string | undefined, path = ''): Promise<DependencyStatus> {
    if (!baseUrl) return 'NotConfigured';
    const url = path ? new URL(path, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString() : baseUrl;
    const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return res.status < 500 ? 'Healthy' : 'Unhealthy';
  }
}
