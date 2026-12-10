import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';

/** The one shared Prisma client. Global so every feature module can inject PrismaService. */
@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class PrismaModule {}
