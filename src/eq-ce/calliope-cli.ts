import { ConfigService } from '@nestjs/config';
import { CalliopeClient } from '../calliope/calliope.client';
import { CerberusTokenClient } from '../calliope/cerberus-token.client';
import { AppConfigService } from '../config/app-config.service';
import type { Env } from '../config/env.schema';
import { validate } from '../config/env.validation';
import { ensureDotenvLoaded } from './dotenv';

/**
 * The same CalliopeClient the API uses, built straight from the validated
 * environment (no Nest context). Outside a client context it reads
 * CALLIOPE_BLOG_ID and authenticates as the deployment's default Cerberus
 * app (CERBERUS_APP_ID / CERBERUS_APP_SECRET via CERBERUS_TOKEN_URL).
 */
export function calliopeFromEnv(): CalliopeClient {
  ensureDotenvLoaded();
  const env = validate(process.env);
  const config = new AppConfigService(new ConfigService<Env, true>(env));
  return new CalliopeClient(config, new CerberusTokenClient(config));
}
