import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useAuth } from './auth';
import { gqlFetch } from './graphql';
import {
  DRAFT_JOBS_QUERY,
  START_DRAFT_MUTATION,
  PUBLISH_DRAFT_MUTATION,
  PUBLISH_PREVIEW_QUERY,
  BLOG_CATEGORIES_QUERY,
  BLOG_TAGS_QUERY,
} from './draft-operations';
import type {
  BlogCategoriesData,
  BlogTagsData,
  DraftJobsData,
  PublishDraftData,
  PublishPreviewData,
  StartDraftData,
} from './draft-operations';
import { ACTIVE_DRAFT_STATUSES } from './draft-types';
import type { CoverImageInput, DraftJob, PublishDraftInput, StartDraftInput } from './draft-types';

export const draftKeys = {
  jobs: (blogUuid: string | null) => ['draft-jobs', blogUuid] as const,
  categories: (clientKey: string) => ['blog-categories', clientKey] as const,
  tags: (clientKey: string) => ['blog-tags', clientKey] as const,
};

/** Live draft-job list for one blog; polls every 5s while any job is in flight. */
export function useDraftJobs(blogUuid: string | null) {
  const { token } = useAuth();
  return useQuery({
    queryKey: draftKeys.jobs(blogUuid),
    queryFn: async () => {
      const vars: Record<string, unknown> = {};
      if (blogUuid) vars.blogUuid = blogUuid;
      const data = await gqlFetch<DraftJobsData>(token!, DRAFT_JOBS_QUERY, vars);
      return data.draftJobs;
    },
    enabled: !!blogUuid,
    refetchInterval: (q) =>
      (q.state.data ?? []).some((job) => ACTIVE_DRAFT_STATUSES.includes(job.status)) ? 5000 : false,
  });
}

export function useStartDraft() {
  const { token } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: StartDraftInput) => {
      const vars: Record<string, unknown> = {
        topic: input.topic,
        writerSlug: input.writerSlug,
        site: input.site,
        blogUuid: input.blogUuid,
      };
      if (input.targetQuery) vars.targetQuery = input.targetQuery;
      const data = await gqlFetch<StartDraftData>(token!, START_DRAFT_MUTATION, vars);
      return data.startDraftArticle;
    },
    onSuccess: (job: DraftJob) =>
      void queryClient.invalidateQueries({ queryKey: draftKeys.jobs(job.blogUuid) }),
  });
}

export function usePublishDraft() {
  const { token } = useAuth();
  return useMutation({
    mutationFn: async (input: PublishDraftInput) => {
      const vars: Record<string, unknown> = {
        jobId: input.jobId,
        writerSlug: input.writerSlug,
      };
      const optional = ['categoryId', 'tagIds', 'coverImage', 'publish', 'slug'] as const;
      for (const key of optional) {
        if (input[key] !== undefined) vars[key] = input[key];
      }
      const data = await gqlFetch<PublishDraftData>(token!, PUBLISH_DRAFT_MUTATION, vars);
      return data.publishDraft;
    },
  });
}

export interface PreviewPayloadVariables {
  draft: {
    writerSlug: string;
    title: string;
    excerpt: string;
    body: string;
    metaDescription: string;
    tags: string[];
  };
  clientKey: string;
  categoryId?: string;
  tagIds?: string[];
  coverImage?: CoverImageInput;
  publish?: boolean;
  slug?: string;
}

export function useBlogLists(clientKey: string) {
  const { token } = useAuth();
  const enabled = !!clientKey.trim();
  const categories = useQuery({
    queryKey: draftKeys.categories(clientKey),
    queryFn: async () =>
      (await gqlFetch<BlogCategoriesData>(token!, BLOG_CATEGORIES_QUERY, { clientKey })).blogCategories,
    enabled,
    retry: false,
  });
  const tags = useQuery({
    queryKey: draftKeys.tags(clientKey),
    queryFn: async () =>
      (await gqlFetch<BlogTagsData>(token!, BLOG_TAGS_QUERY, { clientKey })).blogTags,
    enabled,
    retry: false,
  });
  return {
    categories: categories.data ?? [],
    categoriesLoading: enabled && categories.isLoading,
    categoriesError: categories.error ? (categories.error as Error).message : null,
    tags: tags.data ?? [],
    tagsLoading: enabled && tags.isLoading,
    tagsError: tags.error ? (tags.error as Error).message : null,
  };
}

export function usePreviewPayload() {
  const { token } = useAuth();
  return useMutation({
    mutationFn: async (vars: PreviewPayloadVariables) => {
      const data = await gqlFetch<PublishPreviewData>(
        token!,
        PUBLISH_PREVIEW_QUERY,
        vars as unknown as Record<string, unknown>,
      );
      return data.publishPreview;
    },
  });
}
