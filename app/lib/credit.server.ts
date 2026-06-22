// Credit issuance & nightly batch evaluation — Architecture §5.2, §6.2.
//
// For each company accrual in scope:
//   1. Match the highest tier whose min_amount <= accrued net amount.
//   2. Compare the matched reward against credit already issued this period.
//   3. Issue the DELTA up to the matched tier (open question §8 resolved:
//      "issue the delta to the higher tier"). Re-running is a no-op once the
//      issued total equals the matched reward — this is the idempotency guard.
//   4. A post-issuance refund that drops a company below its issued tier is
//      FLAGGED for manual review (no auto-clawback — §8 default).
//
// Credit is issued to the resolved first-location owner via storeCreditAccountCredit.

import { Prisma, type RewardTier } from "@prisma/client";
import db from "../db.server";
import { resolveIssuanceTarget } from "./company.server";
import { getOrCreateConfig } from "./config.server";
import type { AdminGraphqlClient } from "./order.server";
import { matchHighestTier, matchEligibleTier } from "./tiers.server";

const D = Prisma.Decimal;
type Decimal = Prisma.Decimal;

const STORE_CREDIT_CREDIT_MUTATION = `#graphql
  mutation IssueStoreCredit($id: ID!, $creditInput: StoreCreditAccountCreditInput!) {
    storeCreditAccountCredit(id: $id, creditInput: $creditInput) {
      storeCreditAccountTransaction { id }
      userErrors { field message }
    }
  }
`;

export interface IssueResult {
  txnId: string | null;
  errors: string[];
}

/** Call the Shopify store-credit mutation against a resolved owner (§5.2). */
export async function issueStoreCredit(
  admin: AdminGraphqlClient,
  ownerId: string,
  amount: Decimal,
  currency: string,
  expiresAt: Date | null,
): Promise<IssueResult> {
  const res = await admin.graphql(STORE_CREDIT_CREDIT_MUTATION, {
    variables: {
      id: ownerId,
      creditInput: {
        creditAmount: { amount: amount.toFixed(2), currencyCode: currency },
        ...(expiresAt ? { expiresAt: expiresAt.toISOString() } : {}),
      },
    },
  });
  const body = (await res.json()) as any;
  const payload = body?.data?.storeCreditAccountCredit;
  const userErrors: { message: string }[] = payload?.userErrors ?? [];
  const gqlErrors: { message: string }[] = body?.errors ?? [];
  const errors = [...userErrors, ...gqlErrors].map((e) => e.message);
  return {
    txnId: payload?.storeCreditAccountTransaction?.id ?? null,
    errors,
  };
}

export interface EvaluationResult {
  companyId: string;
  periodKey: string;
  accrued: string;
  matchedTierId: string | null;
  matchedReward: string;
  alreadyIssued: string;
  action: "ISSUED" | "SKIPPED" | "FLAGGED" | "NO_TIER" | "NO_TARGET" | "ERROR";
  issuedAmount?: string;
  txnId?: string | null;
  detail?: string;
}

export interface EvaluateOptions {
  /** Limit to a single period; default = evaluate all open accruals. */
  periodKey?: string;
  /** Compute decisions without calling Shopify or persisting issuances. */
  dryRun?: boolean;
}

/** Run the batch evaluation for a shop (§6.2). */
export async function evaluateShop(
  shop: string,
  admin: AdminGraphqlClient,
  opts: EvaluateOptions = {},
): Promise<EvaluationResult[]> {
  const [config, tiers, accruals] = await Promise.all([
    getOrCreateConfig(shop),
    db.rewardTier.findMany({ where: { shop }, orderBy: { minAmount: "asc" } }),
    db.periodAccrual.findMany({
      where: { shop, ...(opts.periodKey ? { periodKey: opts.periodKey } : {}) },
    }),
  ]);

  // §6.3 rollover. In RESET mode (default / legacy parity) each (company, period)
  // accrual is evaluated independently — a new period_key starts accrual at zero.
  // In ACCUMULATE mode totals carry forward: we collapse every period for a
  // company into one cumulative figure under a stable, non-resetting key.
  const evalUnits = config.accumulateFlag
    ? accumulateByCompany(accruals)
    : accruals;

  const results: EvaluationResult[] = [];
  for (const accrual of evalUnits) {
    results.push(
      await evaluateOne(shop, admin, tiers, accrual, opts.dryRun ?? false),
    );
  }
  return results;
}

/** Collapse per-period accruals into one cumulative unit per company (§6.3 accumulate). */
function accumulateByCompany(
  accruals: { companyId: string; periodKey: string; accruedNetAmount: Decimal; currency: string }[],
): { companyId: string; periodKey: string; accruedNetAmount: Decimal; currency: string }[] {
  const byCompany = new Map<
    string,
    { companyId: string; periodKey: string; accruedNetAmount: Decimal; currency: string }
  >();
  for (const a of accruals) {
    const existing = byCompany.get(a.companyId);
    if (existing) {
      existing.accruedNetAmount = (existing.accruedNetAmount as Decimal).plus(
        a.accruedNetAmount as Decimal,
      );
    } else {
      byCompany.set(a.companyId, {
        companyId: a.companyId,
        // Stable key so accumulated credit is deduped across the program's life.
        periodKey: "ACCUMULATE",
        accruedNetAmount: new D(a.accruedNetAmount as Decimal),
        currency: a.currency,
      });
    }
  }
  return [...byCompany.values()];
}

async function evaluateOne(
  shop: string,
  admin: AdminGraphqlClient,
  tiers: RewardTier[],
  accrual: { companyId: string; periodKey: string; accruedNetAmount: Decimal; currency: string },
  dryRun: boolean,
): Promise<EvaluationResult> {
  const accrued = accrual.accruedNetAmount as Decimal;
  // `byAmount` = highest tier the company qualifies for purely by spend (ignores
  // expiry); drives refund/clawback detection. `tier` = the tier it would
  // actually earn right now (also drops expired tiers); drives new issuance.
  const byAmount = matchHighestTier(tiers, accrued);
  const tier = matchEligibleTier(tiers, accrued);

  const base: Omit<EvaluationResult, "action"> = {
    companyId: accrual.companyId,
    periodKey: accrual.periodKey,
    accrued: accrued.toFixed(2),
    matchedTierId: tier?.id ?? null,
    matchedReward: tier ? (tier.rewardAmount as Decimal).toFixed(2) : "0.00",
    alreadyIssued: "0.00",
  };

  // Sum credit already actively issued for this (company, period).
  const issued = await db.creditIssuance.findMany({
    where: {
      shop,
      companyId: accrual.companyId,
      periodKey: accrual.periodKey,
      status: "ISSUED",
    },
  });
  let issuedTotal = new D(0);
  for (const i of issued) issuedTotal = issuedTotal.plus(i.amount as Decimal);
  base.alreadyIssued = issuedTotal.toFixed(2);

  // ---- Refund / clawback detection (independent of tier expiry) ----
  // A tier expiring is NOT a refund: credit already earned stands. So these
  // checks use `byAmount`, the spend-based match, not the eligibility match.
  if (!byAmount) {
    // The company qualifies for no tier by spend at all. If credit was already
    // issued, a refund dropped them below every threshold → manual review.
    if (issuedTotal.gt(0)) {
      await flagForReview(shop, accrual, issuedTotal, "Dropped below all tiers after refund.", dryRun);
      return { ...base, action: "FLAGGED", detail: "below-all-tiers" };
    }
    return { ...base, action: "NO_TIER" };
  }

  if (issuedTotal.gt(byAmount.rewardAmount as Decimal)) {
    // Issued more than even the spend-based tier rewards ⇒ a refund dropped them
    // a tier. (Expiry can't trigger this — it never raises what they qualify for.)
    await flagForReview(shop, accrual, issuedTotal, "Dropped to a lower tier after refund.", dryRun);
    return { ...base, action: "FLAGGED", detail: "dropped-tier" };
  }

  // ---- Issuance (respects expiry) ----
  if (!tier) {
    // Qualifies by spend, but the matching tier has expired → no new issuance.
    // Any credit already issued under it stands; this is a clean no-op.
    return {
      ...base,
      action: issuedTotal.gt(0) ? "SKIPPED" : "NO_TIER",
      detail: "tier-expired",
    };
  }

  const target = tier.rewardAmount as Decimal;

  if (issuedTotal.gte(target)) {
    return { ...base, action: "SKIPPED", detail: "already-at-tier" };
  }

  // Issue the delta up to the matched tier.
  const delta = target.minus(issuedTotal);

  if (dryRun) {
    return { ...base, action: "ISSUED", issuedAmount: delta.toFixed(2), detail: "dry-run" };
  }

  const ownerId = await resolveIssuanceTarget(shop, admin, accrual.companyId);
  if (!ownerId) {
    return { ...base, action: "NO_TARGET", detail: "no resolvable company location" };
  }

  // Persist a PENDING issuance first (audit trail before the external call).
  const issuance = await db.creditIssuance.create({
    data: {
      shop,
      companyId: accrual.companyId,
      periodKey: accrual.periodKey,
      tierId: tier.id,
      amount: delta,
      expiryDate: tier.expiryDate,
      shopifyOwnerId: ownerId,
      status: "PENDING",
      note: issuedTotal.gt(0) ? "delta to higher tier" : "initial issuance",
    },
  });

  const result = await issueStoreCredit(
    admin,
    ownerId,
    delta,
    accrual.currency,
    tier.expiryDate,
  );

  if (result.txnId && result.errors.length === 0) {
    await db.creditIssuance.update({
      where: { id: issuance.id },
      data: { status: "ISSUED", shopifyCreditTxnId: result.txnId, issuedAt: new Date() },
    });
    return { ...base, action: "ISSUED", issuedAmount: delta.toFixed(2), txnId: result.txnId };
  }

  await db.creditIssuance.update({
    where: { id: issuance.id },
    data: { status: "FAILED", note: result.errors.join("; ") || "unknown error" },
  });
  return { ...base, action: "ERROR", detail: result.errors.join("; ") || "issuance failed" };
}

async function flagForReview(
  shop: string,
  accrual: { companyId: string; periodKey: string },
  issuedTotal: Decimal,
  reason: string,
  dryRun: boolean,
): Promise<void> {
  if (dryRun) return;
  const existing = await db.creditIssuance.findFirst({
    where: {
      shop,
      companyId: accrual.companyId,
      periodKey: accrual.periodKey,
      status: "FLAGGED",
    },
  });
  if (existing) return;
  await db.creditIssuance.create({
    data: {
      shop,
      companyId: accrual.companyId,
      periodKey: accrual.periodKey,
      tierId: "",
      amount: new D(0),
      status: "FLAGGED",
      note: `${reason} Issued so far: ${issuedTotal.toFixed(2)}.`,
    },
  });
}
