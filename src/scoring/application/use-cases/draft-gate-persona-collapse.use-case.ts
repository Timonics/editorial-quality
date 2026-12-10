import { Injectable } from '@nestjs/common';
import {
  loadPersonaCollapse,
} from '../../infrastructure/persona-collapse-store';
import {
  type PersonaCollapseGateResult,
  pairMembership,
} from '../../domain/persona-collapse';

/**
 * Informational gate — NOT a hard block (DraftArticleUseCase will surface
 * the warning in DraftJob.warning but never throw here, since persona-collapse
 * is editor-facing signal, not a release gate). Pair this with the hard
 * DraftGateSiteThresholdUseCase: that one throws on missing calibration,
 * this one returns a result for the warning field.
 *
 * Behavior matrix:
 *   verdict doesn't exist (operator hasn't run the check yet)
 *     → { status: 'unchecked' }; DraftArticleUseCase logs DEBUG, no warning surfaced
 *   verdict.passes === true OR writer isn't in any flagged pair
 *     → { status: 'pass' }; no warning surfaced
 *   verdict.passes === false AND writer IS in ≥1 flagged pair
 *     → { status: 'warn', message, pairedWith }; DraftArticleUseCase sets job.warning
 *
 * Future extension (NOT this PR): a future override file could let
 * operators explicitly grant a writer access even when paired. See the
 * Position C / extension discussion in the session notes.
 */
@Injectable()
export class DraftGatePersonaCollapseUseCase {
  async execute(site: string, writerSlug: string): Promise<PersonaCollapseGateResult> {
    const verdict = await loadPersonaCollapse(site);
    if (!verdict) {
      return { status: 'unchecked' };
    }
    const pairedWith = pairMembership(verdict, writerSlug);
    if (pairedWith.length === 0) {
      return { status: 'pass' };
    }
    const others = pairedWith.map((s) => `"${s}"`).join(', ');
    const message =
      `Persona-collapse guard flagged this site: writer "${writerSlug}" is statistically paired with ${others} ` +
      `(cross-writer cosine distance more than 2σ below the site's population mean). ` +
      'Drafts for this writer will proceed, but downstream editorial review may not distinguish them from their twin.';
    return { status: 'warn', message, pairedWith };
  }
}
