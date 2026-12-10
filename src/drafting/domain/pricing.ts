import type { TokenUsage } from './ports/llm.port';

export interface ModelPricing {
  /** USD per single input token (not per million) — per token, not per million. */
  readonly inputPricePerToken: number;
  readonly outputPricePerToken: number;
}

export function calculateCost(usage: TokenUsage, pricing: ModelPricing): number {
  return usage.inputTokens * pricing.inputPricePerToken + usage.outputTokens * pricing.outputPricePerToken;
}

function perMillionToPerToken(inputPerMillion: number, outputPerMillion: number): ModelPricing {
  return { inputPricePerToken: inputPerMillion / 1_000_000, outputPricePerToken: outputPerMillion / 1_000_000 };
}

/**
 * Real, verified pricing (fetched live from
 * platform.claude.com/docs/en/about-claude/pricing, 2026-08-14) — NOT
 * guessed. Claude Sonnet 5's $2/$10 per-MTok introductory rate became
 * the permanent standard price per Anthropic's own pricing-page note
 * (the previously-scheduled Sept 1 increase to $3/$15 will not occur).
 * Covers the current Claude model lineup (Opus 5, Sonnet 5, Haiku 4.5)
 * this project's ANTHROPIC_MODEL env var could realistically be set
 * to, keyed by exact model id string — add an entry here if a new
 * model launches; do not guess a number for an unlisted one, and
 * getAnthropicPricing returns null for anything else — same contract
 * (an unlisted model has no known price). Callers MUST treat that null
 * as "cost unknown", never coerce it to 0.
 */
export const ANTHROPIC_PRICING: Record<string, ModelPricing> = {
  'claude-opus-5': perMillionToPerToken(5, 25),
  'claude-sonnet-5': perMillionToPerToken(2, 10),
  'claude-haiku-4-5-20251001': perMillionToPerToken(1, 5),
};

export function getAnthropicPricing(model: string): ModelPricing | null {
  return ANTHROPIC_PRICING[model] ?? null;
}
