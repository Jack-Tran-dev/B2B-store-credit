// Reward tier logic — Architecture §3.2 / §4.1 reward_tier.
//   - Validation: non-overlapping min_amounts, reward > 0.
//   - Matching: highest tier whose min_amount <= accrued net amount.
//   - Live preview: what each company would receive given current accruals.

import { Prisma, type RewardTier } from "@prisma/client";
import db from "../db.server";
import { validateTiers, type TierInput } from "./tier-validation";

const D = Prisma.Decimal;
type Decimal = Prisma.Decimal;

// Re-export the shared validation so server callers can import from one place.
export { validateTiers };
export type { TierInput };

/** Replace the shop's tier set atomically after validation. */
export async function saveTiers(shop: string, tiers: TierInput[]): Promise<void> {
  const errors = validateTiers(tiers);
  if (errors.length) {
    throw new TierValidationError(errors);
  }

  const sorted = [...tiers].sort(
    (a, b) => Number(a.minAmount) - Number(b.minAmount),
  );

  await db.$transaction([
    db.rewardTier.deleteMany({ where: { shop } }),
    db.rewardTier.createMany({
      data: sorted.map((t, idx) => ({
        shop,
        minAmount: new D(t.minAmount),
        rewardAmount: new D(t.rewardAmount),
        expiryDate: t.expiryDate ? new Date(t.expiryDate) : null,
        sortOrder: idx,
      })),
    }),
  ]);
}

export class TierValidationError extends Error {
  constructor(public errors: string[]) {
    super(errors.join(" "));
    this.name = "TierValidationError";
  }
}

/**
 * Find the single highest qualifying tier for an accrued amount, by amount only.
 * Returns null if the amount qualifies for no tier. Expiry is NOT considered
 * here — this is the "what does this company qualify for by spend" question,
 * used for refund/clawback detection. For issuance/preview eligibility use
 * `matchEligibleTier`, which also drops expired tiers.
 */
export function matchHighestTier(
  tiers: RewardTier[],
  accrued: Decimal,
): RewardTier | null {
  let best: RewardTier | null = null;
  for (const t of tiers) {
    if (accrued.gte(t.minAmount) && (!best || t.minAmount.gt(best.minAmount))) {
      best = t;
    }
  }
  return best;
}

/**
 * A tier with an expiry date stops qualifying once that date has fully passed.
 * The expiry is inclusive of the whole calendar day it names — `expiryDate` is
 * stored at 00:00 UTC of that day, so the tier stays valid through that day and
 * becomes ineligible at the start of the following day.
 */
export function isTierExpired(tier: RewardTier, asOf: Date = new Date()): boolean {
  if (!tier.expiryDate) return false;
  const dayAfterExpiry = tier.expiryDate.getTime() + 24 * 60 * 60 * 1000;
  return asOf.getTime() >= dayAfterExpiry;
}

/**
 * Highest qualifying tier that is also still in effect (not expired) as of the
 * given moment. This is the tier a company would actually earn right now —
 * orders/evaluations after a tier's expiry date no longer match it.
 */
export function matchEligibleTier(
  tiers: RewardTier[],
  accrued: Decimal,
  asOf: Date = new Date(),
): RewardTier | null {
  return matchHighestTier(
    tiers.filter((t) => !isTierExpired(t, asOf)),
    accrued,
  );
}

export interface PreviewRow {
  companyId: string;
  companyName: string | null;
  periodKey: string;
  accrued: string;
  tierId: string | null;
  reward: string;
}

/**
 * Live calculation preview (Architecture §3.2): for every company accrual in the
 * given period set, show the store credit they would currently receive.
 */
export async function previewCredits(
  shop: string,
  periodKey?: string,
): Promise<PreviewRow[]> {
  const [tiers, accruals, companies] = await Promise.all([
    db.rewardTier.findMany({ where: { shop }, orderBy: { minAmount: "asc" } }),
    db.periodAccrual.findMany({
      where: { shop, ...(periodKey ? { periodKey } : {}) },
      orderBy: { accruedNetAmount: "desc" },
    }),
    db.companyAccount.findMany({ where: { shop } }),
  ]);

  const nameByCompany = new Map(
    companies.map((c) => [c.shopifyCompanyId, c.name]),
  );

  return accruals.map((a) => {
    const tier = matchEligibleTier(tiers, a.accruedNetAmount as Decimal);
    return {
      companyId: a.companyId,
      companyName: nameByCompany.get(a.companyId) ?? null,
      periodKey: a.periodKey,
      accrued: (a.accruedNetAmount as Decimal).toFixed(2),
      tierId: tier?.id ?? null,
      reward: tier ? (tier.rewardAmount as Decimal).toFixed(2) : "0.00",
    };
  });
}
