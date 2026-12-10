/**
 * Claim-ledger validation — the round-2 external review (2026-10) found the
 * Phase-3 ledger was self-attested: the same model wrote the claims, the
 * tiers and the derived flags, so one misreading carried into all three.
 * This module enforces the ledger IN CODE, against evidence the code
 * itself recorded (the session's retrieved URLs and the deterministic
 * tool-call log), before the ledger is trusted downstream.
 *
 * Three responsibilities:
 *   1. validateClaimLedger — structural + evidence checks over the model's
 *      ledger. Tiers are OVERRIDDEN by a domain allowlist (the model's
 *      tiering cannot promote a source the code classes as lower).
 *   2. buildDerivedLedgerEntries — derived claims are written by CODE from
 *      the deterministic tool-call log, never re-typed by the model.
 *   3. tierForDomain — the curated allowlist behind the tier override.
 *
 * The verdict is consumed by the draft use case: high-severity findings or
 * a missing ledger set DraftArticleResult.ledgerStatus and route the piece
 * to human review instead of failing open silently.
 */
import type { SourceTier, VerifiedClaim } from './ports/llm.port';

/**
 * Curated domain allowlist for the tier override. Deliberately
 * conservative: a domain is only 'primary' if it IS the publisher,
 * developer, platform holder, regulator, or an official press-release wire
 * (businesswire/prnewswire carry the issuer's own announcement text, so
 * they count as primary FOR ANNOUNCEMENTS — documented choice, not an
 * accident). Everything unlisted is 'aggregator'; the model's tier is
 * never allowed to rank ABOVE the code assignment, so an unlisted domain
 * cannot be promoted by model say-so. Extend these lists as new verticals
 * ship — validation findings will surface domains worth reconsidering.
 */
const PRIMARY_DOMAINS: readonly string[] = [
  // game/platform publishers and storefronts
  'rockstargames.com',
  'playstation.com',
  'xbox.com',
  'microsoft.com',
  'nintendo.com',
  'steampowered.com',
  'valvesoftware.com',
  'epicgames.com',
  'ea.com',
  'ubisoft.com',
  'activision.com',
  'bungie.net',
  // official press-release wires
  'businesswire.com',
  'prnewswire.com',
  'globenewswire.com',
  // government / regulators
  'fda.gov',
  'sec.gov',
  'congress.gov',
  'federalregister.gov',
  'gov.uk',
  'europa.eu',
  'justice.gov',
  'treasury.gov',
  'cdc.gov',
  'nih.gov',
];

const SECONDARY_DOMAINS: readonly string[] = [
  // wire services and major outlets
  'reuters.com',
  'apnews.com',
  'bloomberg.com',
  'ft.com',
  'wsj.com',
  'nytimes.com',
  'washingtonpost.com',
  'bbc.com',
  'bbc.co.uk',
  'theguardian.com',
  'reuters.co.uk',
  // established games/tech press
  'pcgamer.com',
  'ign.com',
  'gamespot.com',
  'polygon.com',
  'theverge.com',
  'kotaku.com',
  'eurogamer.net',
  'gameinformer.com',
  'pcmag.com',
];

const TIER_RANK: Record<SourceTier, number> = { aggregator: 0, secondary: 1, primary: 2 };

/** Maps a hostname to its code-assigned tier. Unlisted hosts are 'aggregator'. */
export function tierForDomain(hostname: string): SourceTier {
  const host = hostname.toLowerCase().replace(/^www\./, '');
  if (PRIMARY_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))) return 'primary';
  if (SECONDARY_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))) return 'secondary';
  return 'aggregator';
}

export interface LedgerValidationFinding {
  readonly severity: 'high' | 'low';
  readonly claimId: string;
  readonly reason: string;
  /**
   * Stable machine-readable identifier for consumers that need to react to
   * a SPECIFIC finding class (e.g. the use case holds a draft when a source
   * URL was never retrieved). Optional: codes are added as consumers need
   * them; never parse `reason` text, it is operator-facing prose.
   */
  readonly code?: LedgerFindingCode;
}

export type LedgerFindingCode =
  | 'source_url_not_retrieved'
  | 'derived_tool_not_called'
  | 'derived_figures_missing'
  | 'derived_quote_present'
  | 'nonderived_pseudo_url'
  | 'quote_missing'
  | 'invalid_url'
  | 'tier_overridden'
  | 'bad_source_date'
  | 'confirmed_requires_primary';

export interface LedgerValidationContext {
  /**
   * Every URL this session actually retrieved — web_search results and
   * fetch_url pages — plus the 'deterministic:<tool>' pseudo-URLs the
   * ledger convention uses for derived claims. A claim whose source_url
   * is not in this set traces to something the pipeline never saw.
   */
  readonly retrievedUrls: ReadonlySet<string>;
  /** The deterministic tool executions recorded by the adapters. */
  readonly deterministicToolCalls: ReadonlyArray<{
    readonly tool: string;
    readonly input: Record<string, unknown>;
    readonly output: string;
  }>;
}

export interface LedgerValidationResult {
  /** The ledger with every tier overridden by the domain allowlist. */
  readonly claims: readonly VerifiedClaim[];
  readonly findings: readonly LedgerValidationFinding[];
  /** True when there are no high-severity findings. */
  readonly valid: boolean;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Test hook: exposes the date check for the spec without widening the public surface. */
export const isRealDateExportedForTests = isRealDate;

/**
 * Extracts the numbers a claim text references. Time conversions like
 * "5:00" and prices like "$79.99" both reduce to digit runs; that is
 * coarse by design — the containment check below is a heuristic tripwire,
 * not a proof.
 */
function numbersIn(text: string): string[] {
  return text.match(/\d+(?:[.:]\d+)*/g) ?? [];
}

/**
 * Heuristic check that a derived claim's value actually came from the
 * recorded tool call: at least one number appearing in the claim (or its
 * quote) must appear in the tool's output. Deliberately one-directional
 * and simple — it catches a claim attributed to a tool whose output
 * contains none of the claim's figures, which is the failure mode the
 * review flagged (model re-typing values it never computed).
 */
function claimMatchesToolOutput(claim: VerifiedClaim, output: string): boolean {
  const haystacks = [claim.claim, claim.quote ?? ''];
  for (const haystack of haystacks) {
    for (const num of numbersIn(haystack)) {
      if (output.includes(num)) return true;
    }
  }
  return false;
}

export function validateClaimLedger(
  ledger: readonly VerifiedClaim[],
  context: LedgerValidationContext,
): LedgerValidationResult {
  const findings: LedgerValidationFinding[] = [];
  const corrected: VerifiedClaim[] = [];

  for (const claim of ledger) {
    let working = claim;

    // (a) source_url membership + derived shape.
    if (claim.derived) {
      const toolMatch = /^deterministic:(.+)$/.exec(claim.source_url);
      if (!toolMatch) {
        findings.push({
          severity: 'high',
          claimId: claim.id,
          reason: `derived claim must use a "deterministic:<tool>" source_url, got "${claim.source_url}"`,
        });
      } else {
        const toolName = toolMatch[1];
        const calls = context.deterministicToolCalls.filter((c) => c.tool === toolName);
        if (calls.length === 0) {
          findings.push({
            severity: 'high',
            claimId: claim.id,
            reason: `derived claim cites "${claim.source_url}" but that tool was never called this session`,
          });
        } else if (!calls.some((c) => claimMatchesToolOutput(claim, c.output))) {
          findings.push({
            severity: 'high',
            claimId: claim.id,
            reason: `derived claim's figures do not appear in any ${toolName} output recorded this session`,
          });
        }
      }
      if (claim.quote !== null) {
        findings.push({
          severity: 'low',
          claimId: claim.id,
          reason: 'derived claim carries a source quote; derived values have no source passage (quote must be null)',
        });
      }
    } else {
      if (claim.source_url.startsWith('deterministic:')) {
        findings.push({
          severity: 'high',
          claimId: claim.id,
          reason: `non-derived claim uses a deterministic pseudo-URL "${claim.source_url}"`,
        });
      } else if (!context.retrievedUrls.has(claim.source_url)) {
        findings.push({
          severity: 'high',
          claimId: claim.id,
          code: 'source_url_not_retrieved',
          reason: `source_url "${claim.source_url}" was never retrieved in this session (unretrieved URLs are treated as fabricated)`,
        });
      }
      if (claim.quote === null) {
        findings.push({
          severity: 'low',
          claimId: claim.id,
          reason: 'non-derived claim has no source quote; the verifier has nothing to check it against',
        });
      }
    }

    // (c) tier override by domain allowlist. The code assignment wins;
    // a model tier MORE favorable than the code tier is a finding (that
    // is exactly the self-attestation loophole), a downgrade is corrected
    // silently.
    if (!claim.source_url.startsWith('deterministic:')) {
      let hostname: string | null = null;
      try {
        hostname = new URL(claim.source_url).hostname;
      } catch {
        findings.push({
          severity: 'high',
          claimId: claim.id,
          reason: `source_url "${claim.source_url}" is not a valid URL`,
        });
      }
      if (hostname) {
        const codeTier = tierForDomain(hostname);
        if (TIER_RANK[claim.tier] > TIER_RANK[codeTier]) {
          findings.push({
            severity: 'low',
            claimId: claim.id,
            reason: `model tier "${claim.tier}" overridden to "${codeTier}" by domain allowlist (${hostname})`,
          });
        }
        if (codeTier !== claim.tier) {
          working = { ...working, tier: codeTier };
        }
      }
    }

    // (d) source_date format.
    if (claim.source_date !== null && !isRealDate(claim.source_date)) {
      findings.push({
        severity: 'high',
        claimId: claim.id,
        reason: `source_date "${claim.source_date}" is not a real YYYY-MM-DD date`,
      });
    }

    // (e) status vs corrected tier: 'confirmed' requires a primary source.
    if (claim.status === 'confirmed' && working.tier !== 'primary') {
      findings.push({
        severity: 'high',
        claimId: claim.id,
        reason: `claim marked "confirmed" but its source is tier "${working.tier}" — downgrade to "reported"`,
      });
    }

    corrected.push(working);
  }

  return {
    claims: corrected,
    findings,
    valid: !findings.some((f) => f.severity === 'high'),
  };
}

/**
 * Writes the derived ledger entries from the recorded deterministic tool
 * calls — code, not the model, produces these, so a derived claim can
 * never be a value the model re-typed. Each call becomes one entry with
 * the ACTUAL input→output as the claim text.
 */
export function buildDerivedLedgerEntries(
  toolCalls: ReadonlyArray<{
    readonly tool: string;
    readonly input: Record<string, unknown>;
    readonly output: string;
  }>,
): VerifiedClaim[] {
  return toolCalls.map((call, index) => ({
    id: `d${index + 1}`,
    claim: `${call.tool}(${summarizeInput(call.input)}) = ${call.output}`,
    source_url: `deterministic:${call.tool}`,
    tier: 'aggregator',
    source_date: null,
    derived: true,
    quote: null,
    status: 'reported' as const,
  }));
}

function summarizeInput(input: Record<string, unknown>): string {
  const parts = Object.entries(input).map(([key, value]) => `${key}=${JSON.stringify(value)}`);
  return parts.join(', ');
}
