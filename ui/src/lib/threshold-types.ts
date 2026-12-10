export interface SiteThreshold {
  calibratedAt: string;
  categoryFloors: {
    ACCURACY: number;
    CLARITY_READABILITY: number;
    EDITORIAL: number;
    SEO: number;
    SOURCES_EVIDENCE: number;
    STRUCTURE_FLOW: number;
  };
  lowConfidence: boolean | null;
  overallThreshold: number;
  sampleSize: number;
  site: string;
}

export interface CalibrationLogEntry {
  at: string;
  level: string;
  message: string;
}

export interface CalibrationRun {
  clientKey: string | null;
  error: string | null;
  failedArticles: number;
  finishedAt: string | null;
  log: CalibrationLogEntry[];
  processedArticles: number;
  runId: string;
  site: string;
  startedAt: string;
  status: string;
  totalArticles: number;
  threshold: SiteThreshold | null;
}
