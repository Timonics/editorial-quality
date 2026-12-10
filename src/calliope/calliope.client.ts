import { Injectable } from '@nestjs/common';
import { currentClientContext } from '../client-configs/domain/client-context';
import { AppConfigService } from '../config/app-config.service';
import { ContentServiceError, ContentServiceNotConfiguredError } from './calliope.errors';
import type {
  CalliopeArticle,
  CalliopeArticleFilter,
  CalliopeArticleSummary,
  CalliopeAuthor,
  CalliopeCreateArticleBody,
  CalliopeListEnvelope,
  CalliopeTaxonomy,
} from './calliope.types';
import { CerberusTokenClient, type AppCredentials } from './cerberus-token.client';

/** Calliope's pageSize cap. */
const MAX_PAGE_SIZE = 100;
/** Bound on "list everything" pagination so a huge blog cannot stall a request. */
const MAX_PAGES = 50;

interface Target {
  readonly baseUrl: string;
  readonly blogId: string;
  readonly app: AppCredentials;
  readonly clientKey?: string;
}

/**
 * EQ's client for the Calliope v1 management API.
 *
 * Who EQ calls as, and which blog: inside a client context (ClientSettings.runAs —
 * every API entry point that knows its client) the client's own Cerberus app and
 * blog; outside one (the eq-ce CLI) the deployment defaults CERBERUS_APP_ID/SECRET
 * and CALLIOPE_BLOG_ID. A method that is given an explicit blogId uses it, but
 * still authenticates as the context's app — Calliope enforces that the app's
 * organization owns that blog (blog.forbidden otherwise).
 */
@Injectable()
export class CalliopeClient {
  constructor(
    private readonly config: AppConfigService,
    private readonly tokens: CerberusTokenClient,
  ) {}

  /** The blog a call without an explicit blogId would use (client context, else CALLIOPE_BLOG_ID). */
  defaultBlogId(): string | null {
    return currentClientContext()?.blogUuid ?? this.config.calliope.defaultBlogId ?? null;
  }

  async listAuthors(blogId?: string): Promise<CalliopeAuthor[]> {
    return this.listAll<CalliopeAuthor>(blogId, 'authors');
  }

  async listCategories(blogId?: string): Promise<CalliopeTaxonomy[]> {
    return this.listAll<CalliopeTaxonomy>(blogId, 'categories');
  }

  async listTags(blogId?: string): Promise<CalliopeTaxonomy[]> {
    return this.listAll<CalliopeTaxonomy>(blogId, 'tags');
  }

  async createTag(name: string, blogId?: string): Promise<CalliopeTaxonomy> {
    return this.request<CalliopeTaxonomy>(this.target(blogId), 'POST', 'tags', { name });
  }

  /** One page of articles, newest first (management order: createdAt desc). Rows carry no `content`. */
  async listArticles(filter: CalliopeArticleFilter = {}, blogId?: string): Promise<CalliopeListEnvelope<CalliopeArticleSummary>> {
    const query = new URLSearchParams();
    if (filter.status) query.set('status', filter.status);
    if (filter.authorId) query.set('authorId', filter.authorId);
    if (filter.categoryId) query.set('categoryId', filter.categoryId);
    query.set('page', String(filter.page ?? 1));
    query.set('pageSize', String(Math.min(filter.pageSize ?? 20, MAX_PAGE_SIZE)));
    return this.request(this.target(blogId), 'GET', `articles?${query.toString()}`);
  }

  /** The full management view of one article (with `content`), or null when it does not exist. */
  async getArticle(articleId: string, blogId?: string): Promise<CalliopeArticle | null> {
    try {
      return await this.request<CalliopeArticle>(this.target(blogId), 'GET', `articles/${encodeURIComponent(articleId)}`);
    } catch (error) {
      if (error instanceof ContentServiceError && error.status === 404) return null;
      throw error;
    }
  }

  /** Create an article. `body.id` makes the call idempotent: a replay returns the existing article. */
  async createArticle(body: CalliopeCreateArticleBody, blogId?: string): Promise<CalliopeArticle> {
    return this.request<CalliopeArticle>(this.target(blogId), 'POST', 'articles', body);
  }

  private async listAll<T>(blogId: string | undefined, resource: string): Promise<T[]> {
    const target = this.target(blogId);
    const out: T[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const envelope = await this.request<CalliopeListEnvelope<T>>(target, 'GET', `${resource}?page=${page}&pageSize=${MAX_PAGE_SIZE}`);
      out.push(...envelope.data);
      if (out.length >= envelope.meta.total || envelope.data.length === 0) break;
    }
    return out;
  }

  private target(explicitBlogId?: string): Target {
    const context = currentClientContext();
    const { baseUrl } = this.config.calliope;
    const blogId = explicitBlogId ?? this.defaultBlogId();
    const own = context?.cerberusApp;
    const ownComplete = !!own?.appId && !!own.appSecret;
    const fallback = this.config.cerberus.defaultApp;
    const appId = ownComplete ? own.appId : fallback.appId;
    const appSecret = ownComplete ? own.appSecret : fallback.appSecret;

    const missing = [
      ...(!baseUrl ? ['CALLIOPE_BASE_URL'] : []),
      ...(!blogId ? [context ? 'the client blogUuid' : 'CALLIOPE_BLOG_ID'] : []),
      ...(!appId || !appSecret ? [context ? 'cerberusApp (or CERBERUS_APP_ID/SECRET)' : 'CERBERUS_APP_ID/CERBERUS_APP_SECRET'] : []),
    ];
    if (missing.length > 0) throw new ContentServiceNotConfiguredError(missing, context?.clientKey);
    return {
      baseUrl: baseUrl!.replace(/\/+$/, ''),
      blogId: blogId!,
      app: { appId: appId!, appSecret: appSecret! },
      clientKey: context?.clientKey,
    };
  }

  private async request<T>(target: Target, method: 'GET' | 'POST', path: string, body?: unknown, retried = false): Promise<T> {
    const token = await this.tokens.token(target.app, target.clientKey);
    const url = `${target.baseUrl}/v1/blogs/${encodeURIComponent(target.blogId)}/${path}`;
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.config.calliope.timeoutMs),
      });
    } catch (error) {
      throw new ContentServiceError(`Calliope ${method} ${path} failed: ${(error as Error).message}`, null);
    }

    // A 401 with a cached token usually means it was revoked or the app's key
    // rotated: forget it and try once more with a freshly minted one.
    if (res.status === 401 && !retried) {
      this.tokens.invalidate(target.app);
      return this.request<T>(target, method, path, body, true);
    }

    const parsed: unknown = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) {
      const err = (parsed ?? {}) as { code?: unknown; message?: unknown };
      const code = typeof err.code === 'string' ? err.code : null;
      const message = typeof err.message === 'string' ? err.message : `HTTP ${res.status}`;
      throw new ContentServiceError(
        `Calliope ${method} /v1/blogs/${target.blogId}/${path.split('?')[0]} failed: ${message}${code ? ` (${code})` : ''}`,
        res.status,
        code,
      );
    }
    return parsed as T;
  }
}
