// Company & multi-location handling — Architecture §3.3, §7.
//
//   - Orders from all locations of a company are summed (handled by accrual
//     keying on companyId, not locationId).
//   - Store credit is issued to the FIRST location's owner.
//   - If the first location is deleted, fall back to the next location returned
//     first by Shopify; update the cached primary_location_id.

import type { CompanyAccount } from "@prisma/client";
import db from "../db.server";
import type { AdminGraphqlClient } from "./order.server";

const COMPANY_LOCATIONS_QUERY = `#graphql
  query CompanyLocations($id: ID!) {
    company(id: $id) {
      id
      name
      locations(first: 50, sortKey: CREATED_AT) {
        nodes { id name }
      }
    }
  }
`;

/** Upsert the cached company mirror, refreshing name and primary location. */
export async function upsertCompany(
  shop: string,
  admin: AdminGraphqlClient,
  companyGid: string,
): Promise<CompanyAccount | null> {
  const res = await admin.graphql(COMPANY_LOCATIONS_QUERY, {
    variables: { id: companyGid },
  });
  const body = (await res.json()) as any;
  const company = body?.data?.company;
  if (!company) {
    // Company was deleted; drop the mirror.
    await db.companyAccount
      .delete({ where: { shop_shopifyCompanyId: { shop, shopifyCompanyId: companyGid } } })
      .catch(() => undefined);
    return null;
  }

  const primaryLocationId: string | null =
    company.locations?.nodes?.[0]?.id ?? null;

  return db.companyAccount.upsert({
    where: { shop_shopifyCompanyId: { shop, shopifyCompanyId: companyGid } },
    create: {
      shop,
      shopifyCompanyId: companyGid,
      name: company.name ?? null,
      primaryLocationId,
    },
    update: { name: company.name ?? null, primaryLocationId },
  });
}

/**
 * Resolve display names for a set of company GIDs. Returns cached names, and for
 * any company we have no name for (e.g. its companies/create webhook was never
 * received), fetches it from Shopify and caches it — so the UI can always show a
 * name instead of a raw company ID. Self-healing: backfilled names persist.
 */
export async function getCompanyNames(
  shop: string,
  admin: AdminGraphqlClient,
  companyIds: string[],
): Promise<Record<string, string | null>> {
  const ids = [...new Set(companyIds.filter(Boolean))];
  const map: Record<string, string | null> = {};
  if (!ids.length) return map;

  const cached = await db.companyAccount.findMany({
    where: { shop, shopifyCompanyId: { in: ids } },
    select: { shopifyCompanyId: true, name: true },
  });
  for (const c of cached) map[c.shopifyCompanyId] = c.name;

  const missing = ids.filter((id) => !map[id]);
  if (missing.length) {
    const fetched = await Promise.all(
      missing.map((id) => upsertCompany(shop, admin, id).catch(() => null)),
    );
    missing.forEach((id, i) => {
      map[id] = fetched[i]?.name ?? null;
    });
  }
  return map;
}

/**
 * Resolve the store-credit issuance target for a company: the owner of its first
 * location. Refreshes from Shopify if the cached location is missing/deleted (§7).
 * Returns the CompanyLocation GID, or null if the company has no locations.
 */
export async function resolveIssuanceTarget(
  shop: string,
  admin: AdminGraphqlClient,
  companyGid: string,
): Promise<string | null> {
  const cached = await db.companyAccount.findUnique({
    where: { shop_shopifyCompanyId: { shop, shopifyCompanyId: companyGid } },
  });

  // Always re-validate against Shopify so a deleted primary location falls back
  // to the next-first location deterministically.
  const refreshed = await upsertCompany(shop, admin, companyGid);
  return refreshed?.primaryLocationId ?? cached?.primaryLocationId ?? null;
}
