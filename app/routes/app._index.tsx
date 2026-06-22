// SweetNight B2B Store Credit — main admin dashboard.
// Covers UI Requirements (PRD §6): tier management, validation, live preview,
// period selection, reset/accumulate toggle, and the analytics deep link.

import { useMemo, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { Form, useActionData, useLoaderData, useNavigation } from "@remix-run/react";
import {
  Badge,
  Banner,
  BlockStack,
  Box,
  Button,
  ButtonGroup,
  Card,
  Checkbox,
  DataTable,
  FormLayout,
  InlineStack,
  Layout,
  Link,
  Page,
  Select,
  Text,
  TextField,
} from "@shopify/polaris";

import { authenticate } from "../shopify.server";
import { getOrCreateConfig, saveConfig, validateConfig } from "../lib/config.server";
import { saveTiers, TierValidationError, previewCredits } from "../lib/tiers.server";
import { validateTiers } from "../lib/tier-validation";
import { evaluateShop } from "../lib/credit.server";
import { getCompanyNames } from "../lib/company.server";
import { backfillOrders } from "../lib/order.server";
import db from "../db.server";
import { storeCreditReportUrl } from "../lib/links";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;

  // First run: import the store's full B2B order history before showing anything,
  // so rewards reflect pre-install orders too (not just webhook-fed ones). Guarded
  // by a marker so it only runs once; a manual re-sync is available in the UI.
  const config = await getOrCreateConfig(shop);
  let lastSyncedAt = config.backfilledAt;
  if (!lastSyncedAt) {
    await backfillOrders(shop, admin);
    lastSyncedAt = new Date();
    await db.creditProgramConfig.update({
      where: { shop },
      data: { backfilledAt: lastSyncedAt },
    });
  }

  const [tiers, preview] = await Promise.all([
    db.rewardTier.findMany({ where: { shop }, orderBy: { minAmount: "asc" } }),
    previewCredits(shop),
  ]);

  // Resolve a display name for every company shown (backfilling any whose name
  // isn't cached yet) so both tables render names instead of raw company IDs.
  const companyNames = await getCompanyNames(
    shop,
    admin,
    preview.map((p) => p.companyId),
  );

  return json({
    shop,
    reportUrl: storeCreditReportUrl(shop),
    lastSyncedAt: lastSyncedAt ? lastSyncedAt.toISOString() : null,
    companyNames,
    config: {
      periodType: config.periodType,
      periodStart: config.periodStart ? toDateInput(config.periodStart) : "",
      periodEnd: config.periodEnd ? toDateInput(config.periodEnd) : "",
      accumulateFlag: config.accumulateFlag,
      currency: config.currency,
    },
    tiers: tiers.map((t) => ({
      id: t.id,
      minAmount: t.minAmount.toString(),
      rewardAmount: t.rewardAmount.toString(),
      expiryDate: t.expiryDate ? toDateInput(t.expiryDate) : "",
    })),
    preview,
  });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  const shop = session.shop;
  const form = await request.formData();
  const intent = String(form.get("intent"));

  if (intent === "save-config") {
    const periodType = String(form.get("periodType"));
    const input = {
      periodType,
      periodStart: parseDate(form.get("periodStart")),
      periodEnd: parseDate(form.get("periodEnd")),
      accumulateFlag: form.get("accumulateFlag") === "true",
      currency: String(form.get("currency") || "USD"),
    };
    const errors = validateConfig(input);
    if (errors.length) return json({ intent, ok: false, errors }, { status: 422 });
    await saveConfig(shop, input);
    return json({ intent, ok: true, message: "Period settings saved." });
  }

  if (intent === "save-tiers") {
    const raw = String(form.get("tiers") || "[]");
    let parsed: any[];
    try {
      parsed = JSON.parse(raw);
    } catch {
      return json({ intent, ok: false, errors: ["Could not read tier data."] }, { status: 422 });
    }
    const tiers = parsed.map((t) => ({
      minAmount: t.minAmount,
      rewardAmount: t.rewardAmount,
      expiryDate: parseDate(t.expiryDate),
    }));
    try {
      await saveTiers(shop, tiers);
      return json({ intent, ok: true, message: "Tiers saved." });
    } catch (err) {
      if (err instanceof TierValidationError) {
        return json({ intent, ok: false, errors: err.errors }, { status: 422 });
      }
      throw err;
    }
  }

  if (intent === "backfill-orders") {
    const { scanned, imported } = await backfillOrders(shop, admin);
    await db.creditProgramConfig.update({
      where: { shop },
      data: { backfilledAt: new Date() },
    });
    return json({
      intent,
      ok: true,
      message: `Imported ${imported} B2B order${imported === 1 ? "" : "s"} (scanned ${scanned}).`,
    });
  }

  if (intent === "preview-eval" || intent === "run-eval") {
    const dryRun = intent === "preview-eval";
    const results = await evaluateShop(shop, admin, { dryRun });
    return json({ intent, ok: true, dryRun, results });
  }

  return json({ intent, ok: false, errors: ["Unknown action."] }, { status: 400 });
};

interface TierRow {
  minAmount: string;
  rewardAmount: string;
  expiryDate: string;
}

export default function Index() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const nav = useNavigation();
  const submitting = nav.state === "submitting";
  const submittingIntent = nav.formData?.get("intent");

  const [config, setConfig] = useState(data.config);
  const [tiers, setTiers] = useState<TierRow[]>(
    data.tiers.map((t) => ({
      minAmount: t.minAmount,
      rewardAmount: t.rewardAmount,
      expiryDate: t.expiryDate,
    })),
  );

  const isCustom = config.periodType === "CUSTOM";

  // Client-side mirror of server validation for instant feedback.
  const tierErrors = useMemo(() => validateTiers(tiers), [tiers]);

  // "Dirty" tracking for the two save buttons. Remix revalidates the loader
  // after a successful save, so data.config / data.tiers always reflect the
  // currently-saved state. Comparing the local edit state against it means the
  // buttons start disabled, enable on any edit, and disable again once a save
  // lands and the loader data catches up — no manual reset required.
  const configDirty = useMemo(
    () => JSON.stringify(config) !== JSON.stringify(data.config),
    [config, data.config],
  );
  const savedTiers = useMemo(
    () =>
      data.tiers.map((t) => ({
        minAmount: t.minAmount,
        rewardAmount: t.rewardAmount,
        expiryDate: t.expiryDate,
      })),
    [data.tiers],
  );
  const tiersDirty = useMemo(
    () => JSON.stringify(tiers) !== JSON.stringify(savedTiers),
    [tiers, savedTiers],
  );

  const setTier = (i: number, patch: Partial<TierRow>) =>
    setTiers((prev) => prev.map((t, idx) => (idx === i ? { ...t, ...patch } : t)));
  const addTier = () =>
    setTiers((prev) => [...prev, { minAmount: "", rewardAmount: "", expiryDate: "" }]);
  const removeTier = (i: number) => setTiers((prev) => prev.filter((_, idx) => idx !== i));

  const previewRows = data.preview.map((p) => [
    data.companyNames[p.companyId] ?? p.companyName ?? shortGid(p.companyId),
    p.periodKey,
    money(p.accrued, config.currency),
    p.tierId ? money(p.reward, config.currency) : "—",
  ]);

  const evalResults =
    actionData && "results" in actionData ? actionData.results : null;

  return (
    <Page
      title="B2B Store Credit"
      subtitle="Reward B2B companies based on accumulated fulfilled order value."
      primaryAction={{
        content: "View Store Credit Transactions report",
        url: data.reportUrl,
        target: "_blank",
        external: true,
      }}
    >
      <BlockStack gap="500">
        {actionData && "message" in actionData && actionData.ok && actionData.message &&
        actionData.intent !== "backfill-orders" ? (
          <Banner tone="success" title={actionData.message} />
        ) : null}
        {actionData && "errors" in actionData && actionData.errors?.length ? (
          <Banner tone="critical" title="Please fix the following">
            <ul>
              {actionData.errors.map((e: string, i: number) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
          </Banner>
        ) : null}

        <Layout>
          {/* ---------------- Period settings ---------------- */}
          <Layout.AnnotatedSection
            title="Accrual period"
            description="How order value is grouped before rewards are calculated. Applies globally to all B2B companies."
          >
            <Card>
              <Form method="post">
                <input type="hidden" name="intent" value="save-config" />
                <input type="hidden" name="accumulateFlag" value={String(config.accumulateFlag)} />
                <FormLayout>
                  <Select
                    label="Period"
                    name="periodType"
                    options={[
                      { label: "Quarterly", value: "QUARTERLY" },
                      { label: "Semi-annual", value: "SEMI_ANNUAL" },
                      { label: "Annual", value: "ANNUAL" },
                      { label: "Custom date range", value: "CUSTOM" },
                    ]}
                    value={config.periodType}
                    onChange={(v) => setConfig({ ...config, periodType: v })}
                  />
                  {isCustom ? (
                    <FormLayout.Group>
                      <TextField
                        label="Start date"
                        type="date"
                        name="periodStart"
                        value={config.periodStart}
                        onChange={(v) => setConfig({ ...config, periodStart: v })}
                        autoComplete="off"
                      />
                      <TextField
                        label="End date"
                        type="date"
                        name="periodEnd"
                        value={config.periodEnd}
                        onChange={(v) => setConfig({ ...config, periodEnd: v })}
                        autoComplete="off"
                      />
                    </FormLayout.Group>
                  ) : null}
                  <TextField
                    label="Program currency"
                    name="currency"
                    value={config.currency}
                    onChange={(v) => setConfig({ ...config, currency: v.toUpperCase() })}
                    maxLength={3}
                    autoComplete="off"
                    helpText="Single settlement currency. Orders in other currencies are flagged for review."
                  />
                  <Checkbox
                    label="Accumulate totals across periods"
                    checked={config.accumulateFlag}
                    onChange={(v) => setConfig({ ...config, accumulateFlag: v })}
                    helpText={
                      config.accumulateFlag
                        ? "Totals carry forward — credit keeps building across periods."
                        : "Reset mode (default): totals reset to zero each period. Matches the legacy quarterly rule."
                    }
                  />
                  <Box>
                    <Button
                      submit
                      variant="primary"
                      disabled={!configDirty}
                      loading={submitting && submittingIntent === "save-config"}
                    >
                      Save period settings
                    </Button>
                  </Box>
                </FormLayout>
              </Form>
            </Card>
          </Layout.AnnotatedSection>

          {/* ---------------- Reward tiers ---------------- */}
          <Layout.AnnotatedSection
            title="Reward tiers"
            description="When a company’s accrued fulfilled order value reaches a tier, it earns that tier’s store credit. The highest qualifying tier applies."
          >
            <Card>
              <BlockStack gap="400">
                {tierErrors.length ? (
                  <Banner tone="warning" title="Tiers need attention before saving">
                    <ul>
                      {tierErrors.map((e, i) => (
                        <li key={i}>{e}</li>
                      ))}
                    </ul>
                  </Banner>
                ) : null}

                <div className="tier-rows-scroll">
                  <BlockStack gap="300">
                    {tiers.map((t, i) => (
                      <InlineStack key={i} gap="300" align="start" blockAlign="end" wrap={false}>
                      <Box minWidth="140px">
                        <TextField
                          label={`Tier ${i + 1} — Order Amount`}
                          type="number"
                          prefix={config.currency}
                          value={t.minAmount}
                          onChange={(v) => setTier(i, { minAmount: v })}
                          autoComplete="off"
                        />
                      </Box>
                      <Box minWidth="120px">
                        <TextField
                          label="Reward Amount"
                          type="number"
                          prefix={config.currency}
                          value={t.rewardAmount}
                          onChange={(v) => setTier(i, { rewardAmount: v })}
                          autoComplete="off"
                        />
                      </Box>
                      <Box minWidth="140px">
                        <TextField
                          label="Expires (optional)"
                          type="date"
                          value={t.expiryDate}
                          onChange={(v) => setTier(i, { expiryDate: v })}
                          autoComplete="off"
                        />
                      </Box>
                      <Button tone="critical" variant="tertiary" onClick={() => removeTier(i)}>
                        Remove
                      </Button>
                    </InlineStack>
                  ))}
                  {tiers.length === 0 ? (
                    <Text as="p" tone="subdued">
                      No tiers yet. Add one to start rewarding companies.
                    </Text>
                  ) : null}
                  </BlockStack>
                </div>

                <InlineStack gap="300">
                  <Button onClick={addTier}>Add tier</Button>
                  <Form method="post">
                    <input type="hidden" name="intent" value="save-tiers" />
                    <input type="hidden" name="tiers" value={JSON.stringify(tiers)} />
                    <Button
                      submit
                      variant="primary"
                      disabled={tierErrors.length > 0 || !tiersDirty}
                      loading={submitting && submittingIntent === "save-tiers"}
                    >
                      Save tiers
                    </Button>
                  </Form>
                </InlineStack>
              </BlockStack>
            </Card>
          </Layout.AnnotatedSection>

          {/* ---------------- Live preview ---------------- */}
          <Layout.AnnotatedSection
            title="Live preview"
            description="What each company would receive right now, based on current accruals and the saved tiers."
          >
            <Card>
              <BlockStack gap="400">
                {previewRows.length ? (
                  <DataTable
                    columnContentTypes={["text", "text", "numeric", "numeric"]}
                    headings={["Company", "Period", "Accrued (net)", "Store credit"]}
                    rows={previewRows}
                  />
                ) : (
                  <Text as="p" tone="subdued">
                    No company accruals yet. Once fulfilled B2B orders arrive, they appear here.
                  </Text>
                )}

                <InlineStack gap="300" align="space-between" blockAlign="center">
                  <ButtonGroup>
                    <Form method="post">
                      <input type="hidden" name="intent" value="backfill-orders" />
                      <Button submit loading={submitting && submittingIntent === "backfill-orders"}>
                        Sync existing orders
                      </Button>
                    </Form>
                    <Form method="post">
                      <input type="hidden" name="intent" value="preview-eval" />
                      <Button submit loading={submitting && submittingIntent === "preview-eval"}>
                        Recalculate
                      </Button>
                    </Form>
                    <Form method="post">
                      <input type="hidden" name="intent" value="run-eval" />
                      <Button
                        submit
                        variant="primary"
                        tone="success"
                        loading={submitting && submittingIntent === "run-eval"}
                      >
                        Issue credit now
                      </Button>
                    </Form>
                  </ButtonGroup>
                  <BlockStack gap="050" align="end">
                    <Text as="span" tone="subdued" variant="bodySm">
                      Runs automatically each night.
                    </Text>
                    <Text as="span" tone="subdued" variant="bodySm">
                      {data.lastSyncedAt
                        ? `Orders last synced: ${formatSynced(data.lastSyncedAt)}`
                        : "Orders not synced yet."}
                    </Text>
                  </BlockStack>
                </InlineStack>

                {actionData && actionData.intent === "backfill-orders" && actionData.ok &&
                "message" in actionData && actionData.message ? (
                  <Banner tone="success" title={actionData.message} />
                ) : null}

                {evalResults ? (
                  <EvaluationSummary results={evalResults} dryRun={(actionData as any).dryRun} currency={config.currency} companyNames={data.companyNames} />
                ) : null}
              </BlockStack>
            </Card>
          </Layout.AnnotatedSection>
        </Layout>

        <Box paddingBlockEnd="600" />
      </BlockStack>
    </Page>
  );
}

function EvaluationSummary({
  results,
  dryRun,
  currency,
  companyNames,
}: {
  results: any[];
  dryRun: boolean;
  currency: string;
  companyNames: Record<string, string | null>;
}) {
  if (!results.length) {
    return <Banner tone="info" title="Nothing to evaluate yet." />;
  }
  const issued = results.filter((r) => r.action === "ISSUED").length;
  const companyLabel = issued <= 1 ? "company" : "companies";

  if (dryRun) {
    return (
      <Banner
        tone="info"
        title={`Recalculation complete — ${issued} ${companyLabel} would receive credit.`}
      />
    );
  }

  const rows = results.map((r) => [
    companyNames[r.companyId] ?? shortGid(r.companyId),
    r.periodKey,
    money(r.accrued, currency),
    actionBadge(r.action),
    r.issuedAmount ? money(r.issuedAmount, currency) : "—",
    r.detail ?? "",
  ]);
  return (
    <BlockStack gap="300">
      <Banner
        tone="success"
        title={`Evaluation complete — credit issued to ${issued} ${companyLabel}.`}
      />
      <DataTable
        columnContentTypes={["text", "text", "text", "text", "text", "text"]}
        headings={["Company", "Period", "Accrued", "Outcome", "Amount", "Detail"]}
        rows={rows}
      />
    </BlockStack>
  );
}

function actionBadge(action: string) {
  switch (action) {
    case "ISSUED":
      return <Badge tone="success">Issued</Badge>;
    case "SKIPPED":
      return <Badge>Already at tier</Badge>;
    case "FLAGGED":
      return <Badge tone="warning">Review</Badge>;
    case "ERROR":
    case "NO_TARGET":
      return <Badge tone="critical">Error</Badge>;
    default:
      return <Badge tone="info">No tier</Badge>;
  }
}

// ---- formatting helpers ----
function money(amount: string, currency: string): string {
  const n = Number(amount);
  if (Number.isNaN(n)) return amount;
  // Pin the locale so the number formats identically on the server and in the
  // browser. Using the ambient locale (toLocaleString(undefined, …)) lets the
  // merchant's browser locale diverge from Node's, producing a hydration
  // mismatch that makes React discard the SSR tree and re-render — which delays
  // interactivity. "en-US" matches the "USD 1,234.56" grouping used here.
  return `${currency} ${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function shortGid(gid: string): string {
  return gid?.split("/").pop() ?? gid;
}
// Format in UTC with a pinned locale so the server and client render the same
// string (avoids a hydration mismatch from differing timezones/locales).
function formatSynced(iso: string): string {
  return (
    new Date(iso).toLocaleString("en-US", {
      timeZone: "UTC",
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }) + " UTC"
  );
}
function toDateInput(d: string | Date): string {
  return new Date(d).toISOString().slice(0, 10);
}
function parseDate(v: FormDataEntryValue | string | null | undefined): Date | null {
  if (!v) return null;
  const s = String(v);
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}
