import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/**
 * The shared Prisma client. It does not connect at boot: the first query
 * connects, so eq-ce still starts for operators who run it without a database
 * (the CLI); only the database-backed features need DATABASE_URL.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
