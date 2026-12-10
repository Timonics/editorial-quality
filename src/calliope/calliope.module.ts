import { Module } from '@nestjs/common';
import { AppConfigModule } from '../config/app-config.module';
import { CalliopeClient } from './calliope.client';
import { CerberusTokenClient } from './cerberus-token.client';

/** Outbound access to Calliope, authenticated as a Cerberus app (client_credentials). */
@Module({
  imports: [AppConfigModule],
  providers: [CerberusTokenClient, CalliopeClient],
  exports: [CalliopeClient],
})
export class CalliopeModule {}
