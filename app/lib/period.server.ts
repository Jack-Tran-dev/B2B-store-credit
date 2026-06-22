// Period handling — Architecture §4.2 (period_key) and §6.3 (rollover).
//
// period_key is a deterministic string used to partition accrual and issuance
// per company. Standard periods derive from the calendar; CUSTOM periods derive
// from the configured start/end window.

import type { CreditProgramConfig } from "@prisma/client";

export type PeriodType = "QUARTERLY" | "SEMI_ANNUAL" | "ANNUAL" | "CUSTOM";

export interface PeriodWindow {
  /// Deterministic partition key, e.g. "2026-Q3".
  key: string;
  start: Date;
  /// Exclusive upper bound.
  end: Date;
}

/**
 * Resolve the period window that `at` falls into, given the program config.
 * For CUSTOM, the single configured window is authoritative.
 */
export function resolvePeriod(
  config: Pick<
    CreditProgramConfig,
    "periodType" | "periodStart" | "periodEnd"
  >,
  at: Date,
): PeriodWindow {
  const type = config.periodType as PeriodType;
  const year = at.getUTCFullYear();

  switch (type) {
    case "QUARTERLY": {
      const q = Math.floor(at.getUTCMonth() / 3); // 0..3
      const startMonth = q * 3;
      return {
        key: `${year}-Q${q + 1}`,
        start: utc(year, startMonth, 1),
        end: utc(year, startMonth + 3, 1),
      };
    }
    case "SEMI_ANNUAL": {
      const h = at.getUTCMonth() < 6 ? 0 : 1;
      const startMonth = h * 6;
      return {
        key: `${year}-H${h + 1}`,
        start: utc(year, startMonth, 1),
        end: utc(year, startMonth + 6, 1),
      };
    }
    case "ANNUAL": {
      return {
        key: `${year}-ANNUAL`,
        start: utc(year, 0, 1),
        end: utc(year + 1, 0, 1),
      };
    }
    case "CUSTOM": {
      const start = config.periodStart ?? utc(year, 0, 1);
      const end = config.periodEnd ?? utc(year + 1, 0, 1);
      // Custom period uses a config-stable key (Architecture §4.2 custom-<configId>).
      return {
        key: `custom-${iso(start)}_${iso(end)}`,
        start,
        end,
      };
    }
    default:
      throw new Error(`Unknown period type: ${config.periodType}`);
  }
}

/** Derive only the period_key for a given fulfillment date. */
export function periodKeyFor(
  config: Pick<CreditProgramConfig, "periodType" | "periodStart" | "periodEnd">,
  at: Date,
): string {
  return resolvePeriod(config, at).key;
}

function utc(year: number, month: number, day: number): Date {
  // month may overflow (e.g. 12) — Date normalizes it.
  return new Date(Date.UTC(year, month, day, 0, 0, 0, 0));
}

function iso(d: Date): string {
  return d.toISOString().slice(0, 10);
}
