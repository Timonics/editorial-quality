/**
 * Shared normalization shape for the P3 mechanical metrics (EQ-CE
 * scoring engine). Every mechanical metric scores a raw measurement
 * against a "good range" — even ones that look like pure "more is
 * always better" metrics (source count, quote count) actually plateau
 * rather than reward unboundedly, so `hardCeiling: null` just models
 * that as "no penalty beyond the target, ever" instead of needing a
 * separate code path. One function, one set of four numbers per
 * metric — no per-metric branching logic anywhere else.
 */
export interface TargetRange {
  /** raw <= hardFloor -> score 0. */
  readonly hardFloor: number;
  /** raw in [targetMin, targetMax] -> score 100. */
  readonly targetMin: number;
  readonly targetMax: number;
  /** raw >= hardCeiling -> score 0. null = the 100 plateau extends upward forever (no upper penalty). */
  readonly hardCeiling: number | null;
}

function lerp(x: number, x0: number, x1: number, y0: number, y1: number): number {
  if (x1 === x0) return y1;
  return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
}

/** Trapezoid scoring: 0 at/beyond hardFloor, ramping to 100 across [targetMin,targetMax], ramping back to 0 at/beyond hardCeiling (or staying 100 forever if hardCeiling is null). */
export function scoreTargetRange(raw: number, range: TargetRange): number {
  const { hardFloor, targetMin, targetMax, hardCeiling } = range;
  if (raw <= hardFloor) return 0;
  if (raw < targetMin) return clamp(lerp(raw, hardFloor, targetMin, 0, 100));
  if (raw <= targetMax) return 100;
  if (hardCeiling === null) return 100;
  if (raw >= hardCeiling) return 0;
  return clamp(lerp(raw, targetMax, hardCeiling, 100, 0));
}

function clamp(score: number): number {
  return Math.max(0, Math.min(100, score));
}
