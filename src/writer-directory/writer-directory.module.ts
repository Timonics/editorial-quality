import { Module } from '@nestjs/common';
import { CalliopeModule } from '../calliope/calliope.module';
import { WRITER_DIRECTORY_PORT } from './domain/ports/writer-directory.port';
import { CalliopeWriterDirectoryAdapter } from './infrastructure/calliope/calliope-writer-directory.adapter';

@Module({
  imports: [CalliopeModule],
  providers: [{ provide: WRITER_DIRECTORY_PORT, useClass: CalliopeWriterDirectoryAdapter }],
  exports: [WRITER_DIRECTORY_PORT],
})
export class WriterDirectoryModule {}
