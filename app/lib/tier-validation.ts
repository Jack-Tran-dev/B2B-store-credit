// Pure tier validation — Architecture §3.2.
//
// Shared between the server (authoritative check before persisting) and the
// client (instant feedback in the UI). No Prisma / DB / server-only imports, so
// it is safe to bundle into the browser. Comparisons use Number, which is more
// than precise enough for the validation rules (positivity, distinctness,
// monotonic rewards). Monetary persistence still uses Decimal server-side.

export interface TierInput {
  id?: string;
  minAmount: string | number;
  rewardAmount: string | number;
  // Date when persisting server-side; string when validating raw client input.
  expiryDate?: Date | string | null;
}

/**
 * Validate the full set of tiers as a group.
 * Returns a list of human-readable error messages; empty = valid.
 */
export function validateTiers(tiers: TierInput[]): string[] {
  const errors: string[] = [];
  if (tiers.length === 0) return errors;

  const seenMins = new Set<number>();
  for (let i = 0; i < tiers.length; i++) {
    const t = tiers[i];
    const min = toNumber(t.minAmount);
    const reward = toNumber(t.rewardAmount);
    const label = `Tier ${i + 1}`;

    if (min === null || min < 0) {
      errors.push(`${label}: minimum order amount must be a number ≥ 0.`);
    }
    if (reward === null || reward <= 0) {
      errors.push(`${label}: reward must be greater than 0.`);
    }
    if (min !== null) {
      if (seenMins.has(min)) {
        errors.push(
          `${label}: duplicate minimum amount ${min}. Each tier needs a distinct threshold.`,
        );
      }
      seenMins.add(min);
    }
  }

  // "Prevent overlapping amounts": a higher minimum must reward at least as much
  // as a lower one, otherwise the tiers are non-monotonic / overlapping in effect.
  const sorted = tiers
    .map((t) => ({ min: toNumber(t.minAmount), reward: toNumber(t.rewardAmount) }))
    .filter((t) => t.min !== null && t.reward !== null)
    .sort((a, b) => (a.min as number) - (b.min as number));

  for (let i = 1; i < sorted.length; i++) {
    if ((sorted[i].reward as number) < (sorted[i - 1].reward as number)) {
      errors.push(
        `Tier thresholds overlap: a higher minimum (${sorted[i].min}) ` +
          `rewards less than a lower minimum. Rewards must increase with the threshold.`,
      );
      break;
    }
  }

  return errors;
}

function toNumber(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}
