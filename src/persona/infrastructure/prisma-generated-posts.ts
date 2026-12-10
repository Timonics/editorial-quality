import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import type { GeneratedPostsPort } from '../domain/ports/generated-posts.port';

/** Reads the records eq-ce keeps of the articles it wrote. */
@Injectable()
export class PrismaGeneratedPosts implements GeneratedPostsPort {
  constructor(private readonly prisma: PrismaService) {}

  async generatedAmong(postUuids: readonly string[]): Promise<Set<string>> {
    if (postUuids.length === 0) return new Set();
    const rows = await this.prisma.generatedPost.findMany({
      where: { postUuid: { in: [...postUuids] } },
      select: { postUuid: true },
    });
    return new Set(rows.map((row) => row.postUuid));
  }
}
