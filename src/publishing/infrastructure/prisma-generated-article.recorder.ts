import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AppConfigService } from '../../config/app-config.service';

/**
 * Remembers which articles EQ itself wrote (the generated_posts table), so
 * the persona builder never learns a writer's voice from EQ's own output.
 * No database (the CLI) means nothing to record.
 */
@Injectable()
export class GeneratedArticleRecorder {
  constructor(
    private readonly config: AppConfigService,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  async record(articleId: string, tenantId: string): Promise<boolean> {
    if (!this.config.databaseUrl || !this.prisma) return false;
    await this.prisma.generatedPost.upsert({
      where: { postUuid: articleId },
      create: { postUuid: articleId, tenantId },
      update: {},
    });
    return true;
  }
}
