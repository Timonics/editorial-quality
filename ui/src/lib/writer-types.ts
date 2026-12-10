import type { CategoryScores } from './draft-types';

export interface WriterPersona {
  articleCount: number;
  confidence: string;
  description: string;
  styleVector: Record<string, number>;
  voiceTargets: Record<string, number>;
  writerName: string | null;
  writerSlug: string;
}

export interface WriterCategoryWeights {
  derivedFromSubmissions: number;
  recalibratedAt: string;
  weights: CategoryScores;
  writerSlug: string;
}

export interface WriterFeedbackSummary {
  categoryConcernCounts: {
    factual: number;
    length: number;
    missingAngle: number;
    offBrand: number;
    sourceQuality: number;
    structure: number;
    tone: number;
  };
  recentNotes: { note: string; submittedAt: string }[];
  totalSubmissions: number;
  voiceFailCount: number;
  voicePassCount: number;
  voicePassRate: number | null;
  writerSlug: string;
}
