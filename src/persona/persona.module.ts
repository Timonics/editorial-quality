import { Module } from '@nestjs/common';
import { PrismaModule } from '../common/prisma/prisma.module';
import { WriterDirectoryModule } from '../writer-directory/writer-directory.module';
import { GetWriterPersonaUseCase } from './application/use-cases/get-writer-persona.use-case';
import { GENERATED_POSTS_PORT } from './domain/ports/generated-posts.port';
import { PrismaGeneratedPosts } from './infrastructure/prisma-generated-posts';
import { PersonaResolver } from './presentation/persona.resolver';

@Module({
  // PrismaModule explicitly (not only via AppModule's global import): the eq-ce CLI
  // boots DraftingModule/PublishingModule standalone, without AppModule.
  imports: [WriterDirectoryModule, PrismaModule],
  providers: [
    GetWriterPersonaUseCase,
    PersonaResolver,
    PrismaGeneratedPosts,
    { provide: GENERATED_POSTS_PORT, useExisting: PrismaGeneratedPosts },
  ],
  exports: [GetWriterPersonaUseCase],
})
export class PersonaModule {}
