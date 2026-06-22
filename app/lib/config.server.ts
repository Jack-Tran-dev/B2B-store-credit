// Program configuration access — Architecture §4.1 credit_program_config.
// Single active row (global config) per shop in v1.

import type { CreditProgramConfig } from "@prisma/client";
import db from "../db.server";

/** Fetch the shop's program config, creating the default (legacy-parity) row if absent. */
export async function getOrCreateConfig(
  shop: string,
): Promise<CreditProgramConfig> {
  const existing = await db.creditProgramConfig.findUnique({ where: { shop } });
  if (existing) return existing;

  // Architecture §2: default = quarterly, reset mode (legacy parity).
  const config = await db.creditProgramConfig.create({
    data: {
      shop,
      periodType: "QUARTERLY",
      accumulateFlag: false,
      currency: "USD",
    },
  });

  // Seed the two legacy tiers ($25k→$500, $50k→$1200) for backward compatibility
  // (Architecture §2), but only if the shop has no tiers yet.
  const tierCount = await db.rewardTier.count({ where: { shop } });
  if (tierCount === 0) {
    await db.rewardTier.createMany({
      data: [
        { shop, minAmount: "25000", rewardAmount: "500", sortOrder: 0 },
        { shop, minAmount: "50000", rewardAmount: "1200", sortOrder: 1 },
      ],
    });
  }

  return config;
}

export interface ConfigInput {
  periodType: string;
  periodStart?: Date | null;
  periodEnd?: Date | null;
  accumulateFlag: boolean;
  currency: string;
}

export function validateConfig(input: ConfigInput): string[] {
  const errors: string[] = [];
  const valid = ["QUARTERLY", "SEMI_ANNUAL", "ANNUAL", "CUSTOM"];
  if (!valid.includes(input.periodType)) {
    errors.push(`Period type must be one of: ${valid.join(", ")}.`);
  }
  if (input.periodType === "CUSTOM") {
    if (!input.periodStart || !input.periodEnd) {
      errors.push("Custom period requires both a start and an end date.");
    } else if (input.periodStart >= input.periodEnd) {
      errors.push("Custom period start must be before its end.");
    }
  }
  if (!input.currency || input.currency.length !== 3) {
    errors.push("Currency must be a 3-letter ISO code.");
  }
  return errors;
}

export async function saveConfig(
  shop: string,
  input: ConfigInput,
): Promise<CreditProgramConfig> {
  const prev = await db.creditProgramConfig.findUnique({ where: { shop } });
  const saved = await db.creditProgramConfig.upsert({
    where: { shop },
    create: { shop, ...normalize(input) },
    update: normalize(input),
  });

  // When the period *definition* changes, re-bucket all existing data so the
  // whole program reflects the new period (and past issuances stay deduped).
  // Dynamic import avoids a static config↔order module cycle.
  if (periodDefinitionChanged(prev, saved)) {
    const { resyncPeriods } = await import("./order.server");
    await resyncPeriods(shop);
  }

  return saved;
}

/** True if the new config partitions accruals differently from the old one. */
function periodDefinitionChanged(
  prev: CreditProgramConfig | null,
  next: CreditProgramConfig,
): boolean {
  if (!prev) return false; // first save — nothing to re-bucket.
  if (prev.periodType !== next.periodType) return true;
  if (next.periodType === "CUSTOM") {
    return (
      !sameDate(prev.periodStart, next.periodStart) ||
      !sameDate(prev.periodEnd, next.periodEnd)
    );
  }
  return false;
}

function sameDate(a: Date | null, b: Date | null): boolean {
  if (a === null || b === null) return a === b;
  return a.getTime() === b.getTime();
}

function normalize(input: ConfigInput) {
  const isCustom = input.periodType === "CUSTOM";
  return {
    periodType: input.periodType,
    periodStart: isCustom ? input.periodStart ?? null : null,
    periodEnd: isCustom ? input.periodEnd ?? null : null,
    accumulateFlag: input.accumulateFlag,
    currency: input.currency.toUpperCase(),
  };
}
