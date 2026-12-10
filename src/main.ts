import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { AppConfigService } from './config/app-config.service';
import { mountDashboardIfBuilt } from './ui-static';

// Some fault-tolerance knobs (pipeline retry delays, research cache TTL) are
// read straight from process.env, which never sees ConfigService's
// envFilePath (.env.local/.env) loading. Load the same files into
// process.env, same precedence as ConfigModule (envFilePath lists
// .env.local first, so it wins).
import { config as loadEnv } from 'dotenv';
loadEnv({ path: '.env' });
loadEnv({ path: '.env.local', override: true });

/** Loopback-ish bind values where external traffic can never arrive (EQCE-009). */
function isLoopbackHost(host: string): boolean {
  return (
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '::ffff:127.0.0.1' ||
    host === 'localhost'
  );
}

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const logger = app.get(Logger);
  app.useLogger(logger);

  // The built EQ dashboard (ui/dist) rides in the production image and is
  // served from this same port when present; absent (API-only image, CLI,
  // dev boot) it is a no-op.
  mountDashboardIfBuilt(app.getHttpAdapter().getInstance() as never, logger);

  const config = app.get(AppConfigService);
  // Bind interface comes from HOST (EQCE-009) — loopback by default so an
  // unauthenticated instance isn't reachable off the machine; external
  // binds require an explicit HOST=0.0.0.0.
  await app.listen(config.port, config.host);

  // Sentinel review (WARN): the loopback default silently changes the
  // binding for any pre-existing deployment that relied on the old
  // all-interfaces default — make the effective bind visible at boot so
  // "connection refused after upgrade" is diagnosable from the logs.
  logger.log({ host: config.host, port: config.port, nodeEnv: config.nodeEnv }, 'eq-ce API listening');
  if (config.nodeEnv === 'production' && isLoopbackHost(config.host)) {
    logger.warn(
      { host: config.host },
      'API bound to loopback in production — external traffic will be refused. ' +
        'Set HOST=0.0.0.0 to accept external traffic.',
    );
  }
}

void bootstrap();
