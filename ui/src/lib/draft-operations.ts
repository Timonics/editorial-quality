import type {
  DraftJob,
  BlogTaxonomy,
  PublishDraftInput,
  PublishDraftResult,
  PublishPreviewResult,
  StartDraftInput,
} from './draft-types';

const CATEGORY_SCORES = /* GraphQL */ `
  fragment EqUiCategoryScores on CategoryScoresType {
    ACCURACY
    CLARITY_READABILITY
    EDITORIAL
    SEO
    SOURCES_EVIDENCE
    STRUCTURE_FLOW
  }
`;

const ARTICLE_SCORE = /* GraphQL */ `
  fragment EqUiArticleScore on ArticleScoreType {
    categoryScores { ...EqUiCategoryScores }
    metrics { category name normalizedScore rawValue }
    overallScore
    passBarResult {
      failures { metric observedValue reason }
      missingMetrics
      pass
    }
    usage { inputTokens outputTokens }
  }
  ${CATEGORY_SCORES}
`;

const VOICE_MATCH = /* GraphQL */ `
  fragment EqUiVoiceMatch on VoiceMatchType {
    distanceSigma
    driftStatus
    similarity
    topDeviations { draftValue feature sigma writerMean }
  }
`;

export const DRAFT_JOB_FRAGMENT = /* GraphQL */ `
  fragment EqUiDraftJob on DraftJobType {
    blogUuid
    body
    completedAt
    currentPhase
    errorMessage
    excerpt
    holds
    jobId
    log { at level message }
    metadata { metaDescription tags }
    phaseDetail
    phaseStartedAt
    plagiarism { passed spans }
    restartCount
    rewriteCount
    score { ...EqUiArticleScore }
    scoreHistory { ...EqUiArticleScore }
    secondaryQueries
    site
    sources
    startedAt
    status
    targetQuery
    title
    topic
    usage { inputTokens outputTokens }
    voiceMatch { ...EqUiVoiceMatch }
    voiceMatchHistory { ...EqUiVoiceMatch }
    warning
    writerSlug
  }
  ${ARTICLE_SCORE}
  ${VOICE_MATCH}
`;

export const DRAFT_JOBS_QUERY = /* GraphQL */ `
  query EqUiDraftJobs($blogUuid: String, $status: DraftJobStatus, $limit: Int) {
    draftJobs(blogUuid: $blogUuid, status: $status, limit: $limit) {
      ...EqUiDraftJob
    }
  }
  ${DRAFT_JOB_FRAGMENT}
`;

export const START_DRAFT_MUTATION = /* GraphQL */ `
  mutation EqUiStartDraftArticle(
    $topic: String!
    $writerSlug: String!
    $site: String!
    $blogUuid: String!
    $targetQuery: String
  ) {
    startDraftArticle(
      topic: $topic
      writerSlug: $writerSlug
      site: $site
      blogUuid: $blogUuid
      targetQuery: $targetQuery
    ) {
      ...EqUiDraftJob
    }
  }
  ${DRAFT_JOB_FRAGMENT}
`;

export const PUBLISH_DRAFT_MUTATION = /* GraphQL */ `
  mutation EqUiPublishDraft(
    $jobId: String!
    $writerSlug: String!
    $categoryId: String
    $tagIds: [String!]
    $coverImage: CoverImageInputType
    $publish: Boolean
    $slug: String
  ) {
    publishDraft(
      jobId: $jobId
      writerSlug: $writerSlug
      categoryId: $categoryId
      tagIds: $tagIds
      coverImage: $coverImage
      publish: $publish
      slug: $slug
    ) {
      articleId
      mismatches
      payload
      payloadSentAt
      readBackMatched
      requestedPublished
      warnings
    }
  }
`;

export const PUBLISH_PREVIEW_QUERY = /* GraphQL */ `
  query EqUiPublishPreview(
    $draft: PublishPreviewDraftInput!
    $clientKey: String!
    $categoryId: String
    $tagIds: [String!]
    $coverImage: CoverImageInputType
    $publish: Boolean
    $slug: String
  ) {
    publishPreview(
      draft: $draft
      clientKey: $clientKey
      categoryId: $categoryId
      tagIds: $tagIds
      coverImage: $coverImage
      publish: $publish
      slug: $slug
    ) {
      payload
      warnings
    }
  }
`;

export const BLOG_CATEGORIES_QUERY = /* GraphQL */ `
  query EqUiBlogCategories($clientKey: String!) {
    blogCategories(clientKey: $clientKey) {
      id
      name
      slug
    }
  }
`;

export const BLOG_TAGS_QUERY = /* GraphQL */ `
  query EqUiBlogTags($clientKey: String!) {
    blogTags(clientKey: $clientKey) {
      id
      name
      slug
    }
  }
`;

export interface DraftJobsData {
  draftJobs: DraftJob[];
}

export interface StartDraftData {
  startDraftArticle: DraftJob;
}

export interface PublishDraftData {
  publishDraft: PublishDraftResult;
}

export interface PublishPreviewData {
  publishPreview: PublishPreviewResult;
}

export interface BlogCategoriesData {
  blogCategories: BlogTaxonomy[];
}

export interface BlogTagsData {
  blogTags: BlogTaxonomy[];
}

export type { PublishDraftInput, StartDraftInput };
