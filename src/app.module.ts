import { Module } from '@nestjs/common';
import { GraphQLModule } from '@nestjs/graphql';
import { ApolloDriver, type ApolloDriverConfig } from '@nestjs/apollo';
import { ApolloServerPluginLandingPageLocalDefault } from '@apollo/server/plugin/landingPage/default';
import { AppConfigService } from './config/app-config.service';
import { join } from 'path';
import { tmpdir } from 'os';
import { AppConfigModule } from './config/app-config.module';
import { LoggingModule } from './logging/logging.module';
import { PrismaModule } from './common/prisma/prisma.module';
import { HealthModule } from './health/health.module';
import { PersonaModule } from './persona/persona.module';
import { DraftingModule } from './drafting/drafting.module';
import { PublishingModule } from './publishing/publishing.module';
import { FeedbackModule } from './feedback/feedback.module';
import { ClientConfigsModule } from './client-configs/client-configs.module';
import { AuthModule } from './auth/auth.module';

@Module({
  imports: [
    AppConfigModule,
    LoggingModule,
    PrismaModule,
    HealthModule,
    // Code-first: the schema is generated from the @ObjectType/@Field/
    // @Resolver decorators in persona/drafting's presentation layers,
    // so descriptions live right next to the resolver code and can't
    // drift out of sync with it. autoSchemaFile writes the generated
    // SDL to disk for review/diffing; it is not hand-maintained.
    //
    // Path selection: in dev, write to src/schema.gql so the file is
    // next to the resolvers for easy review (committed-checked). In
    // production (NODE_ENV=production), the source TypeScript is not
    // shipped in the image (only dist/ + node_modules/ + the supervisor),
    // so src/ doesn't exist; writing there would fail with EACCES at
    // boot. Use os.tmpdir() instead — always writable, sandboxed per
    // process, and the file is review-only so /tmp is fine.
    GraphQLModule.forRootAsync<ApolloDriverConfig>({
      driver: ApolloDriver,
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        autoSchemaFile:
          process.env.NODE_ENV === 'production'
            ? join(tmpdir(), 'eq-ce-schema.gql')
            : join(process.cwd(), 'src/schema.gql'),
        sortSchema: true,
        // The auth guards (@timonics/auth-guard) read the request from the GraphQL context.
        context: ({ req }: { req: unknown }) => ({ req }),
        // The legacy Playground is gone; the landing page is Apollo Sandbox, switched by
        // GRAPHQL_PLAYGROUND. CSRF prevention is switched by GRAPHQL_CSRF_PREVENTION.
        playground: false,
        introspection: true,
        csrfPrevention: config.graphql.csrfPrevention,
        plugins: config.graphql.playground
          ? [ApolloServerPluginLandingPageLocalDefault({ embed: true, includeCookies: false })]
          : [],
      }),
    }),
    PersonaModule,
    DraftingModule,
    PublishingModule,
    FeedbackModule,
    // Cerberus JWT on every call (health checks are @Public); tenant = the token's org.
    AuthModule,
    ClientConfigsModule,
  ],
})
export class AppModule {}
