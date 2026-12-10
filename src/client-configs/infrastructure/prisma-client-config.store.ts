import { Injectable } from '@nestjs/common';
import { Prisma, type ClientConfig } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import {
  ClientBlogTakenError,
  ClientConfigExistsError,
  type ClientConfigPatch,
  type ClientConfigStore,
  type NewClientConfig,
  type StoredClientConfig,
} from '../domain/client-config.types';

/**
 * True when a unique violation was on the (tenant_id, blog_uuid) index, not the client key.
 * Matches BOTH columns explicitly: drivers report meta.target as the violated columns or the
 * index name, and either shape alone can misclassify a P2002 — a client-key primary-key
 * violation reported with an index name that merely mentions blog_uuid, or a missing target
 * (some Prisma/pg driver versions omit it) that would otherwise surface a raw Prisma error
 * (Sentinel review WARN). Unknown/absent targets fall through to the client-key conflict,
 * never a bare Prisma error.
 */
const isBlogTaken = (error: Prisma.PrismaClientKnownRequestError): boolean => {
  const raw: unknown = error.meta?.target; // the violated columns, or the index name
  const columns: string[] = Array.isArray(raw)
    ? raw.filter((c): c is string => typeof c === 'string')
    : typeof raw === 'string'
      ? [raw]
      : [];
  return columns.some((c) => c.includes('blog_uuid')) && columns.some((c) => c.includes('tenant_id'));
};

const toStored = (row: ClientConfig): StoredClientConfig => ({
  clientKey: row.clientKey,
  tenantId: row.tenantId,
  blogUuid: row.blogUuid,
  domain: row.domain,
  llmProvider: row.llmProvider,
  llmModel: row.llmModel,
  llmBaseUrl: row.llmBaseUrl,
  llmApiKeyEncrypted: row.llmApiKeyEncrypted,
  cerberusAppId: row.cerberusAppId,
  cerberusAppSecretEncrypted: row.cerberusAppSecretEncrypted,
  createdBy: row.createdBy,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

@Injectable()
export class PrismaClientConfigStore implements ClientConfigStore {
  constructor(private readonly prisma: PrismaService) {}

  async list(): Promise<StoredClientConfig[]> {
    return (await this.prisma.clientConfig.findMany({ orderBy: { clientKey: 'asc' } })).map(toStored);
  }

  async get(clientKey: string): Promise<StoredClientConfig | null> {
    const row = await this.prisma.clientConfig.findUnique({ where: { clientKey } });
    return row ? toStored(row) : null;
  }

  async findByBlogUuid(blogUuid: string): Promise<StoredClientConfig | null> {
    const row = await this.prisma.clientConfig.findFirst({ where: { blogUuid } });
    return row ? toStored(row) : null;
  }

  async findByDomain(domain: string): Promise<StoredClientConfig | null> {
    const row = await this.prisma.clientConfig.findFirst({
      where: { domain: { equals: domain, mode: 'insensitive' } },
    });
    return row ? toStored(row) : null;
  }

  async create(input: NewClientConfig): Promise<StoredClientConfig> {
    try {
      return toStored(await this.prisma.clientConfig.create({ data: input }));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        if (isBlogTaken(error)) throw new ClientBlogTakenError();
        throw new ClientConfigExistsError(input.clientKey);
      }
      throw error;
    }
  }

  async update(clientKey: string, patch: ClientConfigPatch): Promise<StoredClientConfig | null> {
    try {
      return toStored(await this.prisma.clientConfig.update({ where: { clientKey }, data: patch }));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2025') return null;
        if (error.code === 'P2002' && isBlogTaken(error)) throw new ClientBlogTakenError();
      }
      throw error;
    }
  }

  async delete(clientKey: string): Promise<boolean> {
    const result = await this.prisma.clientConfig.deleteMany({ where: { clientKey } });
    return result.count > 0;
  }
}
