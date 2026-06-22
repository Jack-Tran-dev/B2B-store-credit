// Admin deep links — PRD §3.5 / Architecture §3.3 reporting link.

/**
 * Deep link to Shopify's native Store Credit Transactions report (PRD §3.5).
 * The report lives under Analytics in the new admin. We link to the analytics
 * reports area scoped to the store; confirm the exact report slug for the live
 * Admin version at deploy time (mirrors the Architecture note on confirming
 * Admin specifics at build time).
 */
export function storeCreditReportUrl(shop: string): string {
  const handle = shop.replace(/\.myshopify\.com$/, "");
  return `https://admin.shopify.com/store/${handle}/analytics/reports/store_credit`;
}
