import { LlmNotConfiguredError } from './llm.error';
import { WriterNoSiteThresholdError } from '../../../scoring/domain/errors/writer-no-site-threshold.error';
import {
  AmbiguousWriterError,
  WriterExcludedError,
  WriterNotFoundError,
} from '../../../writer-directory/domain/errors/writer-directory.error';
import { ContentServiceError, ContentServiceNotConfiguredError } from '../../../calliope/calliope.errors';
import { WriterInsufficientContentError } from '../../../persona/domain/errors/persona.error';

/**
 * Fail-fast classification for the never-fail pipeline loop
 * (DraftArticleUseCase.run, batch B3): an error matching this predicate is a
 * CONFIGURATION problem, not a transient one — retrying the pipeline cannot
 * help because the prerequisite (API key, calibrated site threshold,
 * resolvable writer persona, Calliope access: configured app, granted scope,
 * a blog the app's organization owns) is missing or invalid. The job fails
 * immediately with the original error message instead of burning up to
 * MAX_JOB_ATTEMPTS pipeline attempts on an unfixable state.
 *
 * Instanceof-based on purpose: no string matching on error messages, so
 * reworded messages can't silently reclassify an error.
 */
export function isFailFastPipelineError(e: unknown): boolean {
  return (
    e instanceof LlmNotConfiguredError ||
    e instanceof WriterNoSiteThresholdError ||
    e instanceof WriterNotFoundError ||
    e instanceof WriterExcludedError ||
    e instanceof AmbiguousWriterError ||
    e instanceof WriterInsufficientContentError ||
    e instanceof ContentServiceNotConfiguredError ||
    // Calliope refused the app's token or scope (revoked app, missing content:write, foreign blog).
    (e instanceof ContentServiceError && (e.status === 401 || e.status === 403))
  );
}
