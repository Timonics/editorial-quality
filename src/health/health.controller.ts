import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { Public } from '@timonics/auth-guard';
import { DependencyHealthService, type DependencyHealth } from './dependency-health.service';

interface HealthResponse {
  status: 'ok';
}

/** Every dependency runAll() probes — the valid `?service=` values. */
const KNOWN_DEPENDENCIES = ['database', 'searxng', 'calliope', 'cerberus'] as const;

/** Unauthenticated on purpose (probes carry no token); it reveals only names, statuses and latencies. */
@Public()
@Controller('health')
export class HealthController {
  constructor(private readonly dependencies: DependencyHealthService) {}

  @Get()
  check(): HealthResponse {
    // The probe endpoint stays a plain liveness check: it must answer even when a dependency is down,
    // or Kubernetes would restart eq-ce for an outage that is not its own.
    return { status: 'ok' };
  }

  /**
   * Every deployment-wide dependency, one entry each. An unconfigured dependency says so instead of
   * failing. `?service=searxng` narrows it to one; an unknown
   * name is a 400, not an empty 200 — [] and 'no such dependency' must not be indistinguishable
   * (Sentinel review WARN). Always 200 otherwise: a down dependency shows in its entry, it is not a
   * reason to fail a probe.
   */
  @Get('check')
  async checkDependencies(@Query('service') service?: string): Promise<DependencyHealth[]> {
    if (service && !(KNOWN_DEPENDENCIES as readonly string[]).includes(service)) {
      throw new BadRequestException(
        `Unknown dependency "${service}". Valid values: ${KNOWN_DEPENDENCIES.join(', ')}.`,
      );
    }
    const all = await this.dependencies.runAll();
    return service ? all.filter((entry) => entry.name === service) : all;
  }
}
