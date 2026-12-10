import { useQuery } from '@tanstack/react-query';
import { useAuth, handleAuthError } from './auth';
import { gqlFetch } from './graphql';
import {
  BLOG_CATEGORIES_QUERY,
  BLOG_ARTICLES_QUERY,
  BLOG_TAGS_QUERY,
} from './integration-operations';
import type {
  BlogCategoriesData,
  BlogCategory,
  BlogArticlesData,
  BlogArticle,
  BlogTagsData,
  BlogTag,
} from './integration-operations';

export const integrationKeys = {
  blogCategories: (clientKey: string) => ['blog-categories', clientKey] as const,
  blogTags: (clientKey: string) => ['blog-tags', clientKey] as const,
  blogArticles: (clientKey: string, limit: number, categoryId: string | null) =>
    ['blog-articles', clientKey, limit, categoryId] as const,
};

export function useBlogCategories(clientKey: string) {
  const { token } = useAuth();
  const query = useQuery({
    queryKey: integrationKeys.blogCategories(clientKey),
    queryFn: async () =>
      (await gqlFetch<BlogCategoriesData>(token!, BLOG_CATEGORIES_QUERY, { clientKey }))
        .blogCategories,
    enabled: !!clientKey,
    retry: false,
  });
  if (query.error) handleAuthError(query.error);
  return {
    categories: (query.data ?? []) as BlogCategory[],
    isLoading: query.isLoading,
    error: query.error as Error | null,
  };
}

export function useBlogTags(clientKey: string) {
  const { token } = useAuth();
  const query = useQuery({
    queryKey: integrationKeys.blogTags(clientKey),
    queryFn: async () =>
      (await gqlFetch<BlogTagsData>(token!, BLOG_TAGS_QUERY, { clientKey })).blogTags,
    enabled: !!clientKey,
    retry: false,
  });
  if (query.error) handleAuthError(query.error);
  return {
    tags: (query.data ?? []) as BlogTag[],
    isLoading: query.isLoading,
    error: query.error as Error | null,
  };
}

/** Recent articles (any status, newest first); optionally only those in one category. */
export function useBlogArticles(clientKey: string, limit = 100, categoryId?: string) {
  const { token } = useAuth();
  const query = useQuery({
    queryKey: integrationKeys.blogArticles(clientKey, limit, categoryId ?? null),
    queryFn: async () => {
      const vars: Record<string, unknown> = { clientKey, limit };
      if (categoryId) vars.categoryId = categoryId;
      return (await gqlFetch<BlogArticlesData>(token!, BLOG_ARTICLES_QUERY, vars)).blogArticles;
    },
    enabled: !!clientKey,
    retry: false,
  });
  if (query.error) handleAuthError(query.error);
  return {
    articles: (query.data ?? []) as BlogArticle[],
    isLoading: query.isLoading,
    error: query.error as Error | null,
  };
}
