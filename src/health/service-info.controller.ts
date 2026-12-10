import { Controller, Get } from '@nestjs/common';
import { Public } from '@timonics/auth-guard';

/** GET / — who this is. Deliberately sparse: an unauthenticated route must not
 * fingerprint the deployment (environment, version, uptime, endpoint map). */
@Public()
@Controller()
export class ServiceInfoController {
  @Get()
  info(): Record<string, unknown> {
    return {
      service: 'eq-ce',
      status: 'operational',
    };
  }
}
