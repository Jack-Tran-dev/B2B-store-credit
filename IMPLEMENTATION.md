# SweetNight B2B Store Credit — Implementation Notes

This app implements the Technical Architecture Document (v1.0, 9 June 2026) and
the PRD. It is built on the Shopify Remix app template (App Bridge + Polaris +
Prisma).

## How the architecture maps to the code

| Architecture component (§3.3)         | Code |
|---------------------------------------|------|
| Embedded Admin UI                     | `app/routes/app._index.tsx`, `app/routes/app.tsx` |
| Backend API / validation / preview    | `app/lib/config.server.ts`, `app/lib/tiers.server.ts`, `app/lib/tier-validation.ts` |
| Webhook ingester (HMAC, idempotent)   | `app/routes/webhooks.b2b.tsx` |
| Accumulation store (Postgres in prod) | `prisma/schema.prisma` |
| Order facts + accrual rollup          | `app/lib/order.server.ts` |
| Batch evaluator (nightly)             | `app/routes/api.cron.evaluate.tsx` → `app/lib/credit.server.ts` |
| Credit issuer (`storeCreditAccountCredit`) | `app/lib/credit.server.ts` |
| Company / multi-location handling     | `app/lib/company.server.ts` |
| Period logic + rollover               | `app/lib/period.server.ts` |
| Reporting deep link                   | `app/lib/links.ts` |

## Data model (§4)

The 6 core entities are in `prisma/schema.prisma`:
`CreditProgramConfig`, `RewardTier`, `CompanyAccount`, `OrderFact`,
`PeriodAccrual`, `CreditIssuance` — plus a `WebhookEvent` idempotency ledger.

- **SQLite** is used for local dev (zero-config). For production, change the
  datasource `provider` to `postgresql` and set `url` — types are kept portable.
- Money is stored as `Decimal`; enums are documented `String` fields (Prisma
  enums aren't supported on SQLite).
- `period_accrual` is always reconstructable from `order_fact`
  (`recomputeAccrual`), satisfying NFR §9 *Accuracy*.

## Key behaviours

- **Net product amount** (§4.2): `Σ(fulfilled line item discounted unit price × qty)
  − Σ(refund line subtotals)`, shipping & tax excluded. Computed authoritatively
  from the Admin API on every relevant webhook so accrual is event-source-agnostic.
- **Eligibility** (§7): draft / pending / cancelled excluded; only fulfilled
  items count; refunds reduce the net, capped at the fulfilled amount.
- **Tiers** (§3.2): non-overlapping minimums, reward > 0, monotonic rewards;
  validated client-side (instant) and server-side (authoritative).
- **Reset vs accumulate** (§6.3): default = reset (legacy parity); accumulate
  collapses all periods per company under a stable `ACCUMULATE` key.
- **Multi-location** (§3.3): accrual keys on company (sums all locations); credit
  is issued to the first location's owner, re-resolved each run so a deleted
  primary location falls back to the next one.
- **Idempotency** (NFR §9): webhooks dedupe on `X-Shopify-Webhook-Id`; issuance
  is idempotent — re-running issues only the delta up to the matched tier.

## Resolved open questions (§8) — defaults, easily changed

| Question | Default chosen here |
|----------|---------------------|
| Tier upgrade within a period | **Issue the delta** to the higher tier (`credit.server.ts`). |
| Post-issuance refund drops a tier | **Flag for manual review** — no auto-clawback. |
| Mid-period tier edits | Take effect on the **next** nightly run. |

## Running locally

```bash
npm install
npm run setup        # prisma generate + migrate deploy
npm run dev          # shopify app dev — opens a tunnel, installs on a dev store
```

## Nightly batch

Point any scheduler at the protected endpoint once per night:

```bash
curl -X POST "$SHOPIFY_APP_URL/api/cron/evaluate" \
     -H "Authorization: Bearer $CRON_SECRET"
```

It evaluates every installed shop using its stored offline session. The "Issue
credit now" button in the admin runs the same evaluation on demand; "Recalculate
(dry run)" previews decisions without calling Shopify.

## Before going live

- Confirm the exact `storeCreditAccountCredit` mutation shape and owner resource
  against the target Admin API version (Architecture §5.2 note).
- Confirm the Store Credit Transactions report URL slug in `app/lib/links.ts`.
- Switch the Prisma datasource to Postgres and run migrations there.
