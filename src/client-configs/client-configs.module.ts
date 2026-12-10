import { Module } from '@nestjs/common';
import { AppConfigModule } from '../config/app-config.module';
import { ClientRegistry } from './application/client-registry.service';
import { ClientSettings } from './application/client-settings.service';
import { ManageClientConfigsUseCase } from './application/manage-client-configs.use-case';
import { CLIENT_CONFIG_STORE } from './domain/client-config.types';
import { PrismaClientConfigStore } from './infrastructure/prisma-client-config.store';
import { ClientConfigsResolver } from './presentation/client-configs.resolver';

/** Clients (a tenant + a blog each), managed through GraphQL and read by the features that write articles.
 *  Each client row also carries that blog's own LLM config. */
@Module({
  imports: [AppConfigModule],
  providers: [
    PrismaClientConfigStore,
    { provide: CLIENT_CONFIG_STORE, useExisting: PrismaClientConfigStore },
    ClientRegistry,
    ClientSettings,
    ManageClientConfigsUseCase,
    ClientConfigsResolver,
  ],
  exports: [ClientRegistry, ClientSettings],
})
export class ClientConfigsModule {}
