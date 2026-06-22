// Order ingestion & accrual — Architecture §4.2, §6.1, §7.
//
// On each relevant webhook we fetch an authoritative view of the order via the
// Admin GraphQL API and compute the net product amount:
//
//   product_amount_net = Σ(fulfilled line item amounts)  −  Σ(refunded portions)
//                        (discounted unit price × qty,    (refund line subtotals,
//                         shipping & tax excluded)         shipping & tax excluded)
//
// This keeps order_fact reconstructable (NFR §9 Accuracy) regardless of which
// webhook fired or how many times it was redelivered.

import { Prisma } from "@prisma/client";
import db from "../db.server";
import { getOrCreateConfig } from "./config.server";
import { periodKeyFor } from "./period.server";

const D = Prisma.Decimal;
type Decimal = Prisma.Decimal;

// Minimal shape of the Remix admin GraphQL client.
export interface AdminGraphqlClient {
  graphql: (
    query: string,
    options?: { variables?: Record<string, unknown> },
  ) => Promise<Response>;
}

const ORDER_FACTS_QUERY = `#graphql
  query OrderFacts($id: ID!) {
    order(id: $id) {
      id
      createdAt
      cancelledAt
      test
      displayFulfillmentStatus
      currencyCode
      purchasingEntity {
        __typename
        ... on PurchasingCompany {
          company { id name }
          location { id }
        }
      }
      fulfillments(first: 50) {
        createdAt
        fulfillmentLineItems(first: 250) {
          nodes {
            quantity
            lineItem {
              id
              discountedUnitPriceSet { shopMoney { amount currencyCode } }
            }
          }
        }
      }
      refunds(first: 50) {
        refundLineItems(first: 250) {
          nodes {
            quantity
            subtotalSet { shopMoney { amount currencyCode } }
          }
        }
      }
    }
  }
`;

export interface OrderFacts {
  shopifyOrderId: string;
  companyId: string | null;
  locationId: string | null;
  currency: string;
  status: string;
  fulfilledAt: Date | null;
  fulfilledAmount: Decimal;
  refundedAmount: Decimal;
  productAmountNet: Decimal;
  snapshot: string;
}

/** Fetch and compute the authoritative facts for a single order. */
export async function fetchOrderFacts(
  admin: AdminGraphqlClient,
  orderGid: string,
): Promise<OrderFacts | null> {
  const res = await admin.graphql(ORDER_FACTS_QUERY, {
    variables: { id: orderGid },
  });
  const body = (await res.json()) as any;
  const order = body?.data?.order;
  if (!order) return null;

  const purchasing =
    order.purchasingEntity?.__typename === "PurchasingCompany"
      ? order.purchasingEntity
      : null;
  const companyId: string | null = purchasing?.company?.id ?? null;
  const locationId: string | null = purchasing?.location?.id ?? null;

  // Fulfilled product amount (discounted unit price × qty; pre-tax, no shipping).
  let fulfilled = new D(0);
  let fulfilledAt: Date | null = null;
  for (const f of order.fulfillments ?? []) {
    const created = f.createdAt ? new Date(f.createdAt) : null;
    if (created && (!fulfilledAt || created < fulfilledAt)) fulfilledAt = created;
    for (const li of f.fulfillmentLineItems?.nodes ?? []) {
      const unit = li.lineItem?.discountedUnitPriceSet?.shopMoney?.amount ?? "0";
      fulfilled = fulfilled.plus(new D(unit).times(li.quantity ?? 0));
    }
  }

  // Refunded product amount (refund line subtotals; pre-tax, no shipping).
  let refunded = new D(0);
  for (const r of order.refunds ?? []) {
    for (const rli of r.refundLineItems?.nodes ?? []) {
      const sub = rli.subtotalSet?.shopMoney?.amount ?? "0";
      refunded = refunded.plus(new D(sub));
    }
  }

  // Only the refunded portion of *fulfilled* value should reduce accrual; cap at
  // fulfilled so a refund of unfulfilled items never drives net negative (§7).
  if (refunded.gt(fulfilled)) refunded = fulfilled;
  const net = fulfilled.minus(refunded);

  const status = order.cancelledAt
    ? "CANCELLED"
    : (order.displayFulfillmentStatus ?? "UNFULFILLED");

  return {
    shopifyOrderId: order.id,
    companyId,
    locationId,
    currency: order.currencyCode ?? "USD",
    status,
    fulfilledAt,
    fulfilledAmount: fulfilled,
    refundedAmount: refunded,
    productAmountNet: net,
    snapshot: JSON.stringify({
      fulfilledAt: fulfilledAt?.toISOString() ?? null,
      fulfilled: fulfilled.toFixed(2),
      refunded: refunded.toFixed(2),
      capturedFrom: "orderFacts",
    }),
  };
}

/**
 * Ingest one order: fetch facts, upsert order_fact, recompute the affected
 * period accrual. Idempotent on eventId (§6.1).
 */
export async function ingestOrder(
  shop: string,
  admin: AdminGraphqlClient,
  orderGid: string,
  eventId: string | null,
): Promise<void> {
  const facts = await fetchOrderFacts(admin, orderGid);
  if (!facts) return;

  // Draft/pending/cancelled orders are excluded from accrual entirely (§7), but we
  // still persist the fact (net 0 contribution) for auditability.
  const isEligible =
    facts.status !== "CANCELLED" &&
    facts.status !== "DRAFT" &&
    facts.productAmountNet.gt(0);

  const config = await getOrCreateConfig(shop);
  const periodAnchor = facts.fulfilledAt ?? new Date();
  const periodKey = periodKeyFor(config, periodAnchor);

  // If this order previously belonged to a different period/company (rare), we
  // recompute both the old and new accrual partitions below.
  const prior = await db.orderFact.findUnique({
    where: { shop_shopifyOrderId: { shop, shopifyOrderId: facts.shopifyOrderId } },
  });

  await db.orderFact.upsert({
    where: {
      shop_shopifyOrderId: { shop, shopifyOrderId: facts.shopifyOrderId },
    },
    create: {
      shop,
      shopifyOrderId: facts.shopifyOrderId,
      companyId: facts.companyId,
      locationId: facts.locationId,
      periodKey,
      fulfilledAmount: facts.fulfilledAmount,
      refundedAmount: facts.refundedAmount,
      productAmountNet: isEligible ? facts.productAmountNet : new D(0),
      currency: facts.currency,
      status: facts.status,
      fulfilledAt: facts.fulfilledAt,
      lastEventId: eventId,
      lineItemsSnapshot: facts.snapshot,
    },
    update: {
      companyId: facts.companyId,
      locationId: facts.locationId,
      periodKey,
      fulfilledAmount: facts.fulfilledAmount,
      refundedAmount: facts.refundedAmount,
      productAmountNet: isEligible ? facts.productAmountNet : new D(0),
      currency: facts.currency,
      status: facts.status,
      fulfilledAt: facts.fulfilledAt,
      lastEventId: eventId,
      lineItemsSnapshot: facts.snapshot,
    },
  });

  // Recompute every accrual partition this order touched (new + any prior).
  const partitions = new Set<string>();
  if (facts.companyId) partitions.add(`${facts.companyId}|${periodKey}`);
  if (prior?.companyId) partitions.add(`${prior.companyId}|${prior.periodKey}`);
  for (const p of partitions) {
    const [companyId, key] = p.split("|");
    await recomputeAccrual(shop, companyId, key, facts.currency);
  }
}

/**
 * Rebuild period_accrual for (company, period) purely from order_fact rows.
 * Recompute-safe by design (NFR §9 Accuracy).
 */
export async function recomputeAccrual(
  shop: string,
  companyId: string,
  periodKey: string,
  currency = "USD",
): Promise<Decimal> {
  const facts = await db.orderFact.findMany({
    where: { shop, companyId, periodKey },
    select: { productAmountNet: true },
  });

  let total = new D(0);
  for (const f of facts) total = total.plus(f.productAmountNet as Decimal);

  await db.periodAccrual.upsert({
    where: { shop_companyId_periodKey: { shop, companyId, periodKey } },
    create: {
      shop,
      companyId,
      periodKey,
      accruedNetAmount: total,
      currency,
      lastRecomputedAt: new Date(),
    },
    update: { accruedNetAmount: total, lastRecomputedAt: new Date() },
  });

  return total;
}

/** Build an Order GID from a numeric id (webhook payloads carry numeric ids). */
export function orderGid(numericId: string | number): string {
  return `gid://shopify/Order/${numericId}`;
}

// Page through the store's orders, identifying which are B2B. We only pull the
// id + purchasing entity here (cheap); full facts are fetched per B2B order by
// ingestOrder, which keeps the net-amount math in one place. `status:any`
// includes closed/cancelled orders, not just open ones.
const ORDERS_PAGE_QUERY = `#graphql
  query OrdersPage($cursor: String) {
    orders(first: 100, after: $cursor, sortKey: CREATED_AT, query: "status:any") {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        purchasingEntity { __typename }
      }
    }
  }
`;

export interface BackfillResult {
  /** Total orders scanned across all pages. */
  scanned: number;
  /** B2B orders found and ingested. */
  imported: number;
}

/**
 * One-time historical import: scan every existing order in the shop and ingest
 * the B2B ones, so rewards are calculated from the store's full history — not
 * only orders that arrive via webhook after install. Idempotent (ingestOrder
 * dedupes on order id), so it is safe to re-run.
 */
export async function backfillOrders(
  shop: string,
  admin: AdminGraphqlClient,
): Promise<BackfillResult> {
  let cursor: string | null = null;
  let scanned = 0;
  let imported = 0;

  // Hard cap on pages as a runaway guard (100 orders/page → up to 100k orders).
  for (let page = 0; page < 1000; page++) {
    const res: Response = await admin.graphql(ORDERS_PAGE_QUERY, {
      variables: { cursor },
    });
    const body = (await res.json()) as any;
    const conn = body?.data?.orders;
    if (!conn) break;

    for (const node of conn.nodes ?? []) {
      scanned++;
      if (node?.purchasingEntity?.__typename !== "PurchasingCompany") continue;
      try {
        await ingestOrder(shop, admin, node.id, null);
        imported++;
      } catch (err) {
        // Skip a bad order rather than abort the whole import; it can be picked
        // up later by a webhook or a re-run.
        console.error(`[backfill] failed to ingest ${node.id}:`, err);
      }
    }

    if (!conn.pageInfo?.hasNextPage) break;
    cursor = conn.pageInfo.endCursor;
  }

  return { scanned, imported };
}

/**
 * Re-bucket ALL of a shop's historical data under the current period config.
 *
 * Period keys are derived at order-ingest time and frozen onto order_fact /
 * period_accrual. When the merchant changes the period type (e.g. quarterly →
 * semi-annual), existing rows keep their old keys, so the UI shows a mix of
 * schemes. This rebuilds everything so the whole program reflects the new
 * period — orders, accruals, and the period labels on past issuances.
 *
 * Idempotent: safe to re-run; running it when nothing changed is a no-op.
 */
export async function resyncPeriods(shop: string): Promise<void> {
  const config = await getOrCreateConfig(shop);
  const facts = await db.orderFact.findMany({ where: { shop } });

  // The date that decides which period an order belongs to (matches ingest).
  const anchorOf = (f: (typeof facts)[number]) => f.fulfilledAt ?? f.createdAt;

  // 1. Re-derive and persist the period key on every order fact.
  for (const f of facts) {
    const newKey = periodKeyFor(config, anchorOf(f));
    if (newKey !== f.periodKey) {
      await db.orderFact.update({ where: { id: f.id }, data: { periodKey: newKey } });
    }
  }

  // 2. Rebuild period accruals from scratch from the re-keyed facts, atomically.
  const totals = new Map<
    string,
    { companyId: string; periodKey: string; amount: Decimal; currency: string }
  >();
  for (const f of facts) {
    if (!f.companyId) continue;
    const key = periodKeyFor(config, anchorOf(f));
    const mapKey = `${f.companyId}|${key}`;
    const amt = f.productAmountNet as Decimal;
    const cur = totals.get(mapKey);
    if (cur) cur.amount = cur.amount.plus(amt);
    else totals.set(mapKey, { companyId: f.companyId, periodKey: key, amount: new D(amt), currency: f.currency });
  }
  await db.$transaction([
    db.periodAccrual.deleteMany({ where: { shop } }),
    ...[...totals.values()].map((t) =>
      db.periodAccrual.create({
        data: {
          shop,
          companyId: t.companyId,
          periodKey: t.periodKey,
          accruedNetAmount: t.amount,
          currency: t.currency,
          lastRecomputedAt: new Date(),
        },
      }),
    ),
  ]);

  // 3. Re-key historical issuances so the idempotency guard (which looks up
  //    issued credit by period key) keeps matching under the new scheme —
  //    otherwise a re-evaluation would see "nothing issued" and double-issue.
  //    Accumulate-mode issuances use a stable key and are left untouched.
  const issuances = await db.creditIssuance.findMany({ where: { shop } });
  for (const i of issuances) {
    if (i.periodKey === "ACCUMULATE") continue;
    const anchor = anchorDateForPeriodKey(i.periodKey);
    if (!anchor) continue;
    const newKey = periodKeyFor(config, anchor);
    if (newKey !== i.periodKey) {
      await db.creditIssuance.update({ where: { id: i.id }, data: { periodKey: newKey } });
    }
  }
}

/**
 * Recover a representative date (the period's start) from a frozen period key,
 * so an old key can be re-mapped into the current scheme. Returns null for keys
 * we can't anchor (e.g. unrecognised formats).
 */
function anchorDateForPeriodKey(key: string): Date | null {
  const custom = key.match(/^custom-(\d{4}-\d{2}-\d{2})_/);
  if (custom) return new Date(`${custom[1]}T00:00:00.000Z`);
  const q = key.match(/^(\d{4})-Q([1-4])$/);
  if (q) return new Date(Date.UTC(Number(q[1]), (Number(q[2]) - 1) * 3, 1));
  const h = key.match(/^(\d{4})-H([12])$/);
  if (h) return new Date(Date.UTC(Number(h[1]), (Number(h[2]) - 1) * 6, 1));
  const annual = key.match(/^(\d{4})-ANNUAL$/);
  if (annual) return new Date(Date.UTC(Number(annual[1]), 0, 1));
  return null;
}
