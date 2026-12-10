export type DraftJobStatus =
  | 'COMPLETED' | 'DRAFTING' | 'FAILED' | 'PENDING'
  | 'RESEARCHING' | 'REVISING' | 'SCORING';

export const ACTIVE_DRAFT_STATUSES: DraftJobStatus[] = [
  'PENDING', 'RESEARCHING', 'DRAFTING', 'SCORING', 'REVISING',
];

export interface DraftJobLogEntry {
  at: string;
  level: string;
  message: string;
}

export interface CategoryScores {
  ACCURACY: number;
  CLARITY_READABILITY: number;
  EDITORIAL: number;
  SEO: number;
  SOURCES_EVIDENCE: number;
  STRUCTURE_FLOW: number;
}

export interface PassBarFailure {
  metric: string;
  observedValue: number;
  reason: string;
}

export interface ArticleScore {
  categoryScores: CategoryScores;
  metrics: { category: string; name: string; normalizedScore: number; rawValue: number }[];
  overallScore: number;
  passBarResult: {
    failures: PassBarFailure[];
    missingMetrics: string[];
    pass: boolean;
  };
  usage: { inputTokens: number; outputTokens: number };
}

export interface FeatureDeviation {
  draftValue: number;
  feature: string;
  sigma: number | null;
  writerMean: number;
}

export interface VoiceMatch {
  distanceSigma: number | null;
  driftStatus: string;
  similarity: number;
  topDeviations: FeatureDeviation[];
}

export interface DraftMetadata {
  metaDescription: string;
  tags: string[];
}

export interface DraftJob {
  blogUuid: string | null;
  body: string | null;
  completedAt: string | null;
  currentPhase: string | null;
  errorMessage: string | null;
  excerpt: string | null;
  holds: string[];
  jobId: string;
  log: DraftJobLogEntry[];
  metadata: DraftMetadata | null;
  phaseDetail: string | null;
  phaseStartedAt: number | null;
  plagiarism: { passed: boolean; spans: number } | null;
  restartCount: number;
  rewriteCount: number;
  score: ArticleScore | null;
  scoreHistory: ArticleScore[];
  secondaryQueries: string[];
  site: string | null;
  sources: string[];
  startedAt: number | null;
  status: DraftJobStatus;
  targetQuery: string | null;
  title: string | null;
  topic: string | null;
  usage: { inputTokens: number; outputTokens: number };
  voiceMatch: VoiceMatch | null;
  voiceMatchHistory: VoiceMatch[];
  warning: string | null;
  writerSlug: string | null;
}

export interface PublishDraftResult {
  articleId: string;
  mismatches: string[];
  payload: string | null;
  payloadSentAt: string | null;
  readBackMatched: boolean;
  requestedPublished: boolean;
  warnings: string[];
}

export interface PublishPreviewResult {
  payload: string;
  warnings: string[];
}

/** A category or tag on the client's Calliope blog (BlogTaxonomyType). */
export interface BlogTaxonomy {
  id: string;
  name: string;
  slug: string;
}

/** The cover image (CoverImageInputType); publishing needs url, alt, width and height. */
export interface CoverImageInput {
  url: string;
  alt?: string;
  caption?: string;
  credit?: string;
  width?: number;
  height?: number;
}

export interface StartDraftInput {
  topic: string;
  writerSlug: string;
  site: string;
  /** The client's blog — required: every draft belongs to one of the caller organization's blogs. */
  blogUuid: string;
  targetQuery?: string;
}

export interface PublishDraftInput {
  jobId: string;
  writerSlug: string;
  categoryId?: string;
  tagIds?: string[];
  coverImage?: CoverImageInput;
  publish?: boolean;
  slug?: string;
}
