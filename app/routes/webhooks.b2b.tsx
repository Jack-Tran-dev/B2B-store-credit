// B2B store-credit webhook ingester — Architecture §5.1, §6.1.
//
// One idempotent handler for all ingestion topics. HMAC verification is handled
// by authenticate.webhook (it rejects invalid signatures before we run). We
// dedupe on the Shopify webhook id so redeliveries never double-count (§7, NFR
// §9 Idempotency).

import type { ActionFunctionArgs } from "@remix-run/node";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { ingestOrder, orderGid } from "../lib/order.server";
import { upsertCompany } from "../lib/company.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload, webhookId, admin } =
    await authenticate.webhook(request);

  // Idempotency guard: record the delivery; bail if we've seen it before.
  if (webhookId) {
    try {
      await db.webhookEvent.create({
        data: { shop, eventId: webhookId, topic },
      });
    } catch {
      // Unique violation ⇒ already processed this exact delivery.
      console.log(`[webhooks.b2b] duplicate ${topic} ${webhookId} — skipping`);
      return new Response(null, { status: 200 });
    }
  }

  if (!admin) {
    // No admin context (e.g. shop uninstalled). Nothing to enrich against.
    return new Response(null, { status: 200 });
  }

  const body = payload as Record<string, any>;

  try {
    switch (topic) {
      case "ORDERS_FULFILLED":
      case "ORDERS_UPDATED":
      case "ORDERS_CANCELLED":
      case "FULFILLMENTS_CREATE":
      case "REFUNDS_CREATE": {
        const numericId = body.order_id ?? body.id;
        const gid = body.admin_graphql_api_id?.startsWith("gid://shopify/Order/")
          ? body.admin_graphql_api_id
          : orderGid(numericId);
        if (numericId || gid) {
          await ingestOrder(shop, admin, gid, webhookId);
        }
        break;
      }

      case "COMPANIES_CREATE":
      case "COMPANIES_UPDATE": {
        const gid = companyGid(body);
        if (gid) await upsertCompany(shop, admin, gid);
        break;
      }

      case "COMPANIES_DELETE": {
        const gid = companyGid(body);
        if (gid) {
          await db.companyAccount
            .delete({ where: { shop_shopifyCompanyId: { shop, shopifyCompanyId: gid } } })
            .catch(() => undefined);
        }
        break;
      }

      case "COMPANY_LOCATIONS_CREATE":
      case "COMPANY_LOCATIONS_UPDATE":
      case "COMPANY_LOCATIONS_DELETE": {
        // A location change can move the primary-location target (§3.3) — refresh
        // the parent company's cached mirror.
        const parent = body.company_id ?? body.company?.id;
        const gid = parent
          ? `gid://shopify/Company/${String(parent).replace(/\D/g, "")}`
          : null;
        if (gid) await upsertCompany(shop, admin, gid);
        break;
      }

      default:
        console.log(`[webhooks.b2b] unhandled topic ${topic}`);
    }
  } catch (err) {
    // Log and 500 so Shopify retries; the idempotency guard makes retries safe.
    console.error(`[webhooks.b2b] error handling ${topic}:`, err);
    if (webhookId) {
      await db.webhookEvent
        .delete({ where: { shop_eventId: { shop, eventId: webhookId } } })
        .catch(() => undefined);
    }
    return new Response("error", { status: 500 });
  }

  return new Response(null, { status: 200 });
};

function companyGid(body: Record<string, any>): string | null {
  if (typeof body.admin_graphql_api_id === "string" &&
      body.admin_graphql_api_id.includes("/Company/")) {
    return body.admin_graphql_api_id;
  }
  const id = body.id ?? body.company_id;
  if (!id) return null;
  return `gid://shopify/Company/${String(id).replace(/\D/g, "")}`;
}
