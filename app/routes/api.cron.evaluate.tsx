// Nightly batch trigger — Architecture §3.3 (scheduled worker), §6.2.
//
// Designed to be hit by an external scheduler (cron / Cloud Scheduler / GitHub
// Action) once per night:
//
//   curl -X POST https://<app>/api/cron/evaluate \
//        -H "Authorization: Bearer $CRON_SECRET"
//
// It runs the tier evaluation for every installed shop using that shop's stored
// offline session. Guarded by CRON_SECRET so it is not publicly invokable.

import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import db from "../db.server";
import { unauthenticated } from "../shopify.server";
import { evaluateShop, type EvaluationResult } from "../lib/credit.server";

async function run(request: Request) {
  const secret = process.env.CRON_SECRET;
  const auth = request.headers.get("authorization");
  if (!secret || auth !== `Bearer ${secret}`) {
    return json({ error: "unauthorized" }, { status: 401 });
  }

  // Distinct shops that have an offline session installed.
  const sessions = await db.session.findMany({
    where: { isOnline: false },
    select: { shop: true },
    distinct: ["shop"],
  });

  const summary: Record<string, { issued: number; flagged: number; errors: number; total: number }> =
    {};

  for (const { shop } of sessions) {
    try {
      const { admin } = await unauthenticated.admin(shop);
      const results: EvaluationResult[] = await evaluateShop(shop, admin);
      summary[shop] = {
        total: results.length,
        issued: results.filter((r) => r.action === "ISSUED").length,
        flagged: results.filter((r) => r.action === "FLAGGED").length,
        errors: results.filter((r) => r.action === "ERROR" || r.action === "NO_TARGET").length,
      };
    } catch (err) {
      console.error(`[cron.evaluate] failed for ${shop}:`, err);
      summary[shop] = { total: 0, issued: 0, flagged: 0, errors: 1 };
    }
  }

  return json({ ranAt: new Date().toISOString(), shops: summary });
}

export const action = ({ request }: ActionFunctionArgs) => run(request);

// Allow GET for schedulers that only issue GETs (still secret-guarded).
export const loader = ({ request }: LoaderFunctionArgs) => run(request);
