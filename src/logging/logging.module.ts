import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { AppConfigModule } from '../config/app-config.module';
import { AppConfigService } from '../config/app-config.service';
import { pinoTransportFor } from './pino-transport';

@Module({
  imports: [
    AppConfigModule,
    LoggerModule.forRootAsync({
      imports: [AppConfigModule],
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        pinoHttp: {
          level: config.logLevel,
          transport: pinoTransportFor(config.nodeEnv),
          redact: ['req.headers.authorization'],
        },
      }),
    }),
  ],
  exports: [LoggerModule],
})
export class LoggingModule {}
