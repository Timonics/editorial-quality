import type { CalibrationRun, SiteThreshold } from './threshold-types';

const CATEGORY_SCORES = /* GraphQL */ `
  fragment EqUiThresholdCategoryScores on CategoryScoresType {
    ACCURACY
    CLARITY_READABILITY
    EDITORIAL
    SEO
    SOURCES_EVIDENCE
    STRUCTURE_FLOW
  }
`;

export const SITE_THRESHOLD_QUERY = /* GraphQL */ `
  query EqUiSiteThreshold($site: String!) {
    siteThreshold(site: $site) {
      calibratedAt
      categoryFloors { ...EqUiThresholdCategoryScores }
      lowConfidence
      overallThreshold
      sampleSize
      site
    }
  }
  ${CATEGORY_SCORES}
`;

const CALIBRATION_RUN_FIELDS = /* GraphQL */ `
  fragment EqUiCalibrationRun on CalibrationRunType {
    clientKey
    error
    failedArticles
    finishedAt
    log { at level message }
    processedArticles
    runId
    site
    startedAt
    status
    totalArticles
    threshold {
      calibratedAt
      categoryFloors { ...EqUiThresholdCategoryScores }
      lowConfidence
      overallThreshold
      sampleSize
      site
    }
  }
  ${CATEGORY_SCORES}
`;

export const START_CALIBRATION_MUTATION = /* GraphQL */ `
  mutation EqUiStartThresholdCalibration($site: String!, $clientKey: String) {
    startSiteThresholdCalibration(site: $site, clientKey: $clientKey) {
      ...EqUiCalibrationRun
    }
  }
  ${CALIBRATION_RUN_FIELDS}
`;

export const CALIBRATION_RUN_QUERY = /* GraphQL */ `
  query EqUiCalibrationRun($runId: String!) {
    thresholdCalibration(runId: $runId) {
      ...EqUiCalibrationRun
    }
  }
  ${CALIBRATION_RUN_FIELDS}
`;

export interface SiteThresholdData {
  siteThreshold: SiteThreshold | null;
}

export interface StartCalibrationData {
  startSiteThresholdCalibration: CalibrationRun;
}

export interface CalibrationRunData {
  thresholdCalibration: CalibrationRun | null;
}
