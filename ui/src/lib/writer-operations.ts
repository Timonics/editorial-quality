import type {
  WriterCategoryWeights,
  WriterFeedbackSummary,
  WriterPersona,
} from './writer-types';

const CATEGORY_SCORES = /* GraphQL */ `
  fragment EqUiWriterCategoryScores on CategoryScoresType {
    ACCURACY
    CLARITY_READABILITY
    EDITORIAL
    SEO
    SOURCES_EVIDENCE
    STRUCTURE_FLOW
  }
`;

export const WRITER_PERSONA_QUERY = /* GraphQL */ `
  query EqUiWriterPersona($clientKey: String!, $writerSlug: String!) {
    writerPersona(clientKey: $clientKey, writerSlug: $writerSlug) {
      articleCount
      confidence
      description
      styleVector {
        attributionDensity
        avgWordLength
        contractionRate
        emDashDensity
        exclamationDensity
        functionWordRatio
        hapaxRatio
        hedgingDensity
        meanParagraphLength
        meanSentenceLength
        numberDensity
        parentheticalDensity
        passiveVoiceMarkers
        questionDensity
        sentenceLengthVariance
        sentenceStarterVariety
        superlativeDensity
        typeTokenRatio
      }
      voiceTargets {
        attributionsPer200Words
        avgParagraphWords
        avgSentenceWords
        contractionsPer100Words
        emDashesPer200Words
        exclamationsPer200Words
        hedgesPer200Words
        numeralsPer200Words
        parentheticalsPer200Words
        questionsPer200Words
        superlativesPer200Words
      }
      writerName
      writerSlug
    }
  }
`;

export const WRITER_WEIGHTS_QUERY = /* GraphQL */ `
  query EqUiWriterCategoryWeights($clientKey: String!, $writerSlug: String!) {
    writerCategoryWeights(clientKey: $clientKey, writerSlug: $writerSlug) {
      derivedFromSubmissions
      recalibratedAt
      weights { ...EqUiWriterCategoryScores }
      writerSlug
    }
  }
  ${CATEGORY_SCORES}
`;

export const WRITER_FEEDBACK_QUERY = /* GraphQL */ `
  query EqUiWriterFeedbackSummary($clientKey: String!, $writerSlug: String!) {
    writerFeedbackSummary(clientKey: $clientKey, writerSlug: $writerSlug) {
      categoryConcernCounts {
        factual
        length
        missingAngle
        offBrand
        sourceQuality
        structure
        tone
      }
      recentNotes { note submittedAt }
      totalSubmissions
      voiceFailCount
      voicePassCount
      voicePassRate
      writerSlug
    }
  }
`;

export const RECALIBRATE_WEIGHTS_MUTATION = /* GraphQL */ `
  mutation EqUiRecalibrateWriterWeights($clientKey: String!, $writerSlug: String!) {
    recalibrateWriterWeights(clientKey: $clientKey, writerSlug: $writerSlug) {
      derivedFromSubmissions
      recalibratedAt
      weights { ...EqUiWriterCategoryScores }
      writerSlug
    }
  }
  ${CATEGORY_SCORES}
`;

export interface WriterPersonaData {
  writerPersona: WriterPersona;
}

export interface WriterWeightsData {
  writerCategoryWeights: WriterCategoryWeights;
}

export interface WriterFeedbackData {
  writerFeedbackSummary: WriterFeedbackSummary;
}

export interface RecalibrateWeightsData {
  recalibrateWriterWeights: WriterCategoryWeights;
}
