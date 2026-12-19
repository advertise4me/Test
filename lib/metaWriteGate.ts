import "server-only";
import { computeFixedDurationSchedule } from "@/lib/campaignScheduling";
import { deriveLaunchCardFields, type LaunchCampaignPayload, type LaunchCardFields } from "@/lib/launchCardFields";
import {
  buildBudgetMigrationPlan,
  deriveBudgetMigrationCardFields,
  planToApiAllocations,
  type BudgetMigrationCardFields,
} from "@/lib/budgetMigration";
import {
  decideDeleteOrArchive,
  deriveDeleteCardFields,
  type DeletableObjectType,
  type DeleteCardFields,
} from "@/lib/deleteCardFields";
import { deriveActivateCampaignCardFields, type ActivateCampaignCardFields } from "@/lib/activateCampaignCardFields";

// Everything about *which* Meta tools can spend real money and *how* a
// proposed call is summarized / locked down before it ever reaches the
// Graph API. Used by app/api/chat/route.ts (to intercept a write-tool call
// and build the confirmation card) and app/api/meta/confirm-action/route.ts
// (to re-apply the same invariants, hardcoded, right before the API call -
// see enforceExecutionInvariants).

/** The 11 tools in mcp-server/index.ts that create, edit, remove, or activate something on Meta. Everything else (get_ad_account, list_campaigns, list_ad_sets, list_ads, get_insights) is read-only and executes immediately, unchanged. */
export const WRITE_TOOL_NAMES = new Set([
  "create_campaign",
  "create_ad_set",
  "create_ad_creative",
  "create_ad",
  "launch_campaign",
  "update_campaign",
  "update_ad_set",
  "update_ad_status",
  "migrate_campaign_budget_to_ad_sets",
  "delete_or_archive_object",
  "activate_campaign",
]);

export function isWriteTool(name: string): boolean {
  return WRITE_TOOL_NAMES.has(name);
}

type Input = Record<string, unknown>;

/**
 * Shown verbatim in the spend-approval sheet (ConfirmActionCard) for a
 * spendAffecting action - see the "Specifically for any action that
 * creates, edits, launches, or changes the budget of a campaign/ad set"
 * requirement. objectName falls back to "Campaign <id>" / "Ad set <id>"
 * for update_campaign/update_ad_set, since those tools only ever receive
 * an id, never a name - the model would have to have looked the name up
 * in an earlier read-tool call this turn, and that isn't plumbed through
 * to this layer. Good enough for this phase; not blocking on it.
 */
export interface SpendDetails {
  objectName: string;
  budget: string;
  dateRange: string;
}

export type PrepareWriteActionResult =
  | {
      ok: true;
      sanitizedInput: Input;
      summary: string;
      spendAffecting: false;
      imageHash?: string;
      /** Only set for migrate_campaign_budget_to_ad_sets. See components/ConfirmActionCard.tsx. */
      migrationBundle?: BudgetMigrationCardFields;
      /** Only set for delete_or_archive_object. See components/ConfirmActionCard.tsx. */
      deleteBundle?: DeleteCardFields;
    }
  | {
      ok: true;
      sanitizedInput: Input;
      summary: string;
      spendAffecting: true;
      spendDetails: SpendDetails;
      imageHash?: string;
      /** Only set for launch_campaign - the richer, 3-object card fields. See components/ConfirmActionCard.tsx. */
      launchBundle?: LaunchCardFields;
      /** Only set for activate_campaign. See components/ConfirmActionCard.tsx. */
      activateBundle?: ActivateCampaignCardFields;
    }
  | { ok: false; reason: string };

function formatMoney(amount: unknown, currency?: string): string | null {
  if (typeof amount !== "number") return null;
  const value = (amount / 100).toFixed(2);
  return currency ? `${value} ${currency}` : value;
}

function budgetPhrase(input: Input, currency?: string): string | null {
  const daily = formatMoney(input.daily_budget, currency);
  if (daily) return `${daily}/day`;
  const lifetime = formatMoney(input.lifetime_budget, currency);
  if (lifetime) return `${lifetime} lifetime`;
  return null;
}

function formatDate(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/** Only create_ad_set's schema has an end_time field - nothing else here carries a date range at all. */
function dateRangePhrase(input: Input): string {
  const endTime = typeof input.end_time === "string" ? formatDate(input.end_time) : null;
  return endTime ? `Starts today, runs through ${endTime}` : "Starts today, no end date (runs until you pause it)";
}

/**
 * Builds a human-readable summary of a proposed write-tool call, and a
 * sanitized copy of its input with the "create = always PAUSED" and "no
 * activating through this flow" rules already applied - or, if the call
 * can't go through this flow at all (e.g. it's only a request to set status
 * ACTIVE), a reason to hand back to the model instead of a pending action.
 *
 * This only decides what *would* happen - it never calls Meta.
 * enforceExecutionInvariants below is what actually re-applies the PAUSED /
 * no-activate rules at execution time, independent of what's stored here.
 */

/**
 * launch_campaign's own preparation: builds the one canonical payload
 * (LaunchCampaignPayload) that is later (a) shown on the card via
 * deriveLaunchCardFields, (b) the audit-log record, and (c) - completely
 * unchanged - what actually gets sent to Meta in
 * app/api/meta/confirm-action/route.ts. There is deliberately only one
 * place in the whole app that builds this object, so the chat's spoken
 * explanation (built from the same cardFields below) and the card can never
 * disagree - see point 7 of the Dec 2026 bug report.
 *
 * Returns a plain reason string (never a pending action / card) if the
 * model's call is missing something required or is ambiguous - e.g. both a
 * daily and a total budget - rather than ever showing a broken card as
 * ready to approve.
 */
function prepareLaunchCampaign(input: Input): PrepareWriteActionResult {
  const name = input.name;
  const objective = input.objective;
  const adSetName = input.ad_set_name;
  const optimizationGoal = input.optimization_goal;
  const adName = input.ad_name;
  const link = input.link;
  const message = input.message;
  const imageHash = input.image_hash;

  if (
    typeof name !== "string" ||
    !name.trim() ||
    typeof objective !== "string" ||
    typeof adSetName !== "string" ||
    !adSetName.trim() ||
    typeof optimizationGoal !== "string" ||
    typeof adName !== "string" ||
    !adName.trim() ||
    typeof link !== "string" ||
    typeof message !== "string" ||
    !message.trim() ||
    typeof imageHash !== "string" ||
    !imageHash.trim()
  ) {
    return {
      ok: false,
      reason:
        "launch_campaign is missing one or more required fields (name, objective, ad_set_name, optimization_goal, " +
        "ad_name, link, message, image_hash). Fill in every field before proposing this - never call it partially.",
    };
  }

  const hasDaily = typeof input.daily_budget === "number";
  const hasTotal = typeof input.total_budget === "number";
  const hasDuration = typeof input.duration_days === "number";
  if (hasDaily && (hasTotal || hasDuration)) {
    return {
      ok: false,
      reason:
        "Set either daily_budget (an ongoing campaign) or total_budget + duration_days (a fixed-length test), never both.",
    };
  }
  if (hasTotal !== hasDuration) {
    return {
      ok: false,
      reason: "A fixed-length test needs both total_budget and duration_days - you set only one of the two.",
    };
  }
  if (!hasDaily && !hasTotal) {
    return {
      ok: false,
      reason: "A budget is required: either daily_budget, or total_budget together with duration_days.",
    };
  }

  const now = new Date();
  let dailyBudget: number | undefined;
  let lifetimeBudget: number | undefined;
  let endTime: string | undefined;
  let startTime = now.toISOString();

  if (hasDaily) {
    dailyBudget = input.daily_budget as number;
  } else {
    try {
      const schedule = computeFixedDurationSchedule(input.total_budget as number, input.duration_days as number, now);
      lifetimeBudget = schedule.lifetimeBudget;
      endTime = schedule.endTime;
      startTime = schedule.startTime;
    } catch (error) {
      return { ok: false, reason: (error as Error).message };
    }
  }

  const payload: LaunchCampaignPayload = {
    name,
    objective,
    special_ad_categories: Array.isArray(input.special_ad_categories)
      ? (input.special_ad_categories as string[])
      : undefined,
    ad_set_name: adSetName,
    optimization_goal: optimizationGoal,
    billing_event: typeof input.billing_event === "string" ? input.billing_event : undefined,
    countries: Array.isArray(input.countries) ? (input.countries as string[]) : undefined,
    custom_locations: Array.isArray(input.custom_locations)
      ? (input.custom_locations as LaunchCampaignPayload["custom_locations"])
      : undefined,
    age_min: typeof input.age_min === "number" ? input.age_min : undefined,
    age_max: typeof input.age_max === "number" ? input.age_max : undefined,
    genders: Array.isArray(input.genders) ? (input.genders as Array<1 | 2>) : undefined,
    daily_budget: dailyBudget,
    lifetime_budget: lifetimeBudget,
    end_time: endTime,
    start_time: startTime,
    ad_name: adName,
    link,
    message,
    headline: typeof input.headline === "string" ? input.headline : undefined,
    call_to_action: typeof input.call_to_action === "string" ? input.call_to_action : undefined,
    image_hash: imageHash,
  };

  const cardFields = deriveLaunchCardFields(payload);
  const summary =
    `Build a new campaign "${cardFields.campaignName}" (${cardFields.objective}) with ad set "${cardFields.adSetName}" ` +
    `— ${cardFields.budgetLabel}, ${cardFields.dateRangeLabel}, targeting: ${cardFields.targetingSummary} — and an ad ` +
    `using the uploaded image (${cardFields.creativeSummary}). Everything is created PAUSED - nothing goes live or ` +
    "spends until the user explicitly turns it on separately.";

  return {
    ok: true,
    sanitizedInput: { ...payload } as Input,
    summary,
    spendAffecting: true,
    spendDetails: {
      objectName: `${cardFields.campaignName} / ${cardFields.adSetName}`,
      budget: cardFields.budgetLabel,
      dateRange: cardFields.dateRangeLabel,
    },
    launchBundle: cardFields,
    imageHash,
  };
}

/**
 * migrate_campaign_budget_to_ad_sets's preparation: builds the per-ad-set
 * split (lib/budgetMigration.ts's buildBudgetMigrationPlan) from the
 * campaign's real current budget and ad set list the model looked up, and
 * derives both the plain-language summary and the card fields from that one
 * plan - never two independently-worded descriptions of the same move. This
 * is a one-single-confirmed-action change (point 1 of the Dec 2026
 * follow-up): the user is never shown a technical choice between budget
 * types, just the one outcome.
 */
function prepareMigrateCampaignBudget(input: Input): PrepareWriteActionResult {
  const campaignId = input.campaign_id;
  const campaignName = input.campaign_name;
  const budgetType = input.current_budget_type;
  const budgetAmount = input.current_budget_amount;
  const adSets = input.ad_sets;

  if (
    typeof campaignId !== "string" ||
    !campaignId.trim() ||
    typeof campaignName !== "string" ||
    !campaignName.trim() ||
    (budgetType !== "daily" && budgetType !== "lifetime") ||
    typeof budgetAmount !== "number" ||
    !Number.isFinite(budgetAmount) ||
    budgetAmount <= 0 ||
    !Array.isArray(adSets) ||
    adSets.length === 0 ||
    !adSets.every(
      (adSet) =>
        adSet &&
        typeof adSet === "object" &&
        typeof (adSet as Record<string, unknown>).ad_set_id === "string" &&
        typeof (adSet as Record<string, unknown>).ad_set_name === "string",
    )
  ) {
    return {
      ok: false,
      reason:
        "migrate_campaign_budget_to_ad_sets is missing required fields - look up the campaign's current budget " +
        "with list_campaigns and every ad set under it with list_ad_sets first, and pass all of campaign_id, " +
        "campaign_name, current_budget_type, current_budget_amount, and ad_sets.",
    };
  }

  const typedAdSets = adSets as Array<{ ad_set_id: string; ad_set_name: string }>;

  let plan;
  try {
    plan = buildBudgetMigrationPlan(
      {
        name: campaignName,
        dailyBudget: budgetType === "daily" ? budgetAmount : undefined,
        lifetimeBudget: budgetType === "lifetime" ? budgetAmount : undefined,
      },
      typedAdSets.map((adSet) => ({ id: adSet.ad_set_id, name: adSet.ad_set_name })),
    );
  } catch (error) {
    return { ok: false, reason: (error as Error).message };
  }

  const cardFields = deriveBudgetMigrationCardFields(plan, undefined);
  const summary =
    `Move "${cardFields.campaignName}"'s budget (${cardFields.totalBudgetLabel}) from the campaign down to its ` +
    `ad set(s): ${cardFields.allocationLabels.join("; ")}. The total amount doesn't change, and nothing ` +
    "currently running is paused or restarted - only where the budget number lives changes.";

  return {
    ok: true,
    sanitizedInput: {
      campaign_id: campaignId,
      campaign_name: campaignName,
      current_budget_type: budgetType,
      current_budget_amount: budgetAmount,
      ad_sets: typedAdSets,
      allocations: planToApiAllocations(plan).map((allocation) => ({
        ad_set_id: allocation.adSetId,
        daily_budget: allocation.dailyBudget,
        lifetime_budget: allocation.lifetimeBudget,
      })),
    },
    summary,
    spendAffecting: false,
    migrationBundle: cardFields,
  };
}

const DELETABLE_OBJECT_TYPES = new Set<DeletableObjectType>(["campaign", "ad_set", "ad"]);

/**
 * delete_or_archive_object's preparation: the delete-vs-archive decision
 * (lib/deleteCardFields.ts) is made here, once, from the spend figure the
 * model looked up - never left to the model to pick, and never shown to the
 * user as a choice. The same decision is re-derived at execution time
 * (enforceExecutionInvariants below) rather than trusting the stored
 * meta_status blindly.
 */
function prepareDeleteOrArchive(input: Input): PrepareWriteActionResult {
  const objectType = input.object_type;
  const objectId = input.object_id;
  const objectName = input.object_name;
  const lifetimeSpend = input.lifetime_spend;

  if (
    typeof objectType !== "string" ||
    !DELETABLE_OBJECT_TYPES.has(objectType as DeletableObjectType) ||
    typeof objectId !== "string" ||
    !objectId.trim() ||
    typeof objectName !== "string" ||
    !objectName.trim() ||
    (lifetimeSpend !== undefined && typeof lifetimeSpend !== "number")
  ) {
    return {
      ok: false,
      reason:
        "delete_or_archive_object is missing required fields, or lifetime_spend isn't a number - pass " +
        "object_type, object_id, and object_name (looked up first, never invented); call get_insights for " +
        "lifetime_spend first and omit it only if insights genuinely can't be read.",
    };
  }

  const decision = decideDeleteOrArchive({
    objectType: objectType as DeletableObjectType,
    objectName,
    lifetimeSpend: typeof lifetimeSpend === "number" ? lifetimeSpend : undefined,
  });
  const cardFields = deriveDeleteCardFields(decision, undefined);

  const summary =
    `${decision.action === "delete" ? "Permanently delete" : "Archive"} ${cardFields.objectLabel.toLowerCase()} ` +
    `"${objectName}". ${cardFields.spendLabel} ${cardFields.warningLabel}`;

  return {
    ok: true,
    sanitizedInput: {
      object_type: objectType,
      object_id: objectId,
      object_name: objectName,
      lifetime_spend: lifetimeSpend,
      meta_status: decision.metaStatus,
    },
    summary,
    spendAffecting: false,
    deleteBundle: cardFields,
  };
}

/**
 * activate_campaign's preparation: builds the card fields directly from the
 * campaign name and budget the model looked up (list_campaigns, and
 * list_ad_sets if the budget lives there instead - see
 * lib/activateCampaignCardFields.ts) - never invented, never independently
 * restated. This is the composite "turn a currently-paused campaign fully
 * on" action (mcp-server/meta-client.ts's activateCampaignBundle): the
 * campaign, then every ad set under it, then every ad under those ad sets -
 * the same 3-toggle flip chat used to tell users to do by hand in Meta Ads
 * Manager.
 */
function prepareActivateCampaign(input: Input): PrepareWriteActionResult {
  const campaignId = input.campaign_id;
  const campaignName = input.campaign_name;
  const budgetType = input.budget_type;
  const budgetAmount = input.budget_amount;

  if (
    typeof campaignId !== "string" ||
    !campaignId.trim() ||
    typeof campaignName !== "string" ||
    !campaignName.trim() ||
    (budgetType !== "daily" && budgetType !== "lifetime") ||
    typeof budgetAmount !== "number" ||
    !Number.isFinite(budgetAmount) ||
    budgetAmount <= 0
  ) {
    return {
      ok: false,
      reason:
        "activate_campaign is missing required fields - look up the campaign's real name with list_campaigns " +
        "first, and its budget (from list_campaigns if the campaign has its own, otherwise from its ad set via " +
        "list_ad_sets), then pass campaign_id, campaign_name, budget_type, and budget_amount. Never invent any " +
        "of these.",
    };
  }

  const cardFields = deriveActivateCampaignCardFields({ campaignName, budgetType, budgetAmount });
  const summary =
    `Turn campaign "${cardFields.campaignName}" fully on (the campaign, its ad set(s), and its ad(s)) - this ` +
    `will start spending ${cardFields.budgetLabel} on your Meta ad account immediately.`;

  return {
    ok: true,
    sanitizedInput: {
      campaign_id: campaignId,
      campaign_name: campaignName,
      budget_type: budgetType,
      budget_amount: budgetAmount,
    },
    summary,
    spendAffecting: true,
    spendDetails: {
      objectName: cardFields.campaignName,
      budget: cardFields.budgetLabel,
      dateRange: "Starts immediately - runs until you pause it",
    },
    activateBundle: cardFields,
  };
}

export function prepareWriteAction(tool: string, input: Input, currency?: string): PrepareWriteActionResult {
  switch (tool) {
    case "launch_campaign":
      return prepareLaunchCampaign(input);

    case "activate_campaign":
      return prepareActivateCampaign(input);

    case "migrate_campaign_budget_to_ad_sets":
      return prepareMigrateCampaignBudget(input);

    case "delete_or_archive_object":
      return prepareDeleteOrArchive(input);

    case "create_campaign": {
      const budget = budgetPhrase(input, currency) ?? "no budget set here (ad sets will set their own)";
      return {
        ok: true,
        sanitizedInput: { ...input, status: "PAUSED" },
        summary: `Create new campaign "${String(input.name)}" — objective: ${String(input.objective)}, ${budget}, status: PAUSED`,
        spendAffecting: true,
        spendDetails: {
          objectName: String(input.name),
          budget: budgetPhrase(input, currency) ?? "No budget set here — the ad set(s) under it will set their own",
          dateRange: dateRangePhrase(input),
        },
      };
    }

    case "create_ad_set": {
      const budget = budgetPhrase(input, currency) ?? "no budget set here (using the campaign's budget)";
      const targetingParts: string[] = [];
      if (Array.isArray(input.countries) && input.countries.length) {
        targetingParts.push(`countries: ${input.countries.join(", ")}`);
      }
      if (Array.isArray(input.custom_locations) && input.custom_locations.length) {
        targetingParts.push(`${input.custom_locations.length} custom location${input.custom_locations.length === 1 ? "" : "s"}`);
      }
      if (typeof input.age_min === "number" || typeof input.age_max === "number") {
        targetingParts.push(`ages ${input.age_min ?? 13}-${input.age_max ?? 65}`);
      }
      if (Array.isArray(input.genders) && input.genders.length) {
        targetingParts.push(`genders: ${input.genders.map((g) => (g === 1 ? "male" : "female")).join(", ")}`);
      }
      const targeting = targetingParts.length ? targetingParts.join(", ") : "no targeting restrictions (everyone)";
      return {
        ok: true,
        sanitizedInput: { ...input, status: "PAUSED" },
        summary: `Create new ad set "${String(input.name)}" in campaign ${String(input.campaign_id)} — goal: ${String(input.optimization_goal)}, ${targeting}, ${budget}, status: PAUSED`,
        spendAffecting: true,
        spendDetails: {
          objectName: `${String(input.name)} (campaign ${String(input.campaign_id)})`,
          budget: budgetPhrase(input, currency) ?? "No budget set here — uses the campaign's budget",
          dateRange: dateRangePhrase(input),
        },
      };
    }

    // Creative and ad creation don't themselves set a budget or create/edit a
    // campaign/ad set - the spend decision already happened when the ad set's
    // budget was set. Keep these on the simpler Confirm/Cancel card.
    case "create_ad_creative": {
      const media = input.video_id ? `video ${String(input.video_id)}` : `image ${String(input.image_hash)}`;
      const cta = input.call_to_action ? `, button: ${String(input.call_to_action)}` : "";
      return {
        ok: true,
        sanitizedInput: { ...input },
        summary:
          `Create ad creative using ${media} — headline: "${input.headline ? String(input.headline) : "(none)"}", ` +
          `text: "${String(input.message)}", link: ${String(input.link)}${cta}`,
        spendAffecting: false,
        imageHash: typeof input.image_hash === "string" ? input.image_hash : undefined,
      };
    }

    case "create_ad": {
      return {
        ok: true,
        sanitizedInput: { ...input, status: "PAUSED" },
        summary: `Create new ad "${String(input.name)}" in ad set ${String(input.ad_set_id)} using creative ${String(input.creative_id)}, status: PAUSED`,
        spendAffecting: false,
      };
    }

    case "update_campaign":
    case "update_ad_set": {
      const isCampaign = tool === "update_campaign";
      const idField = isCampaign ? "campaign_id" : "ad_set_id";
      const label = isCampaign ? "campaign" : "ad set";
      const sanitized: Input = { ...input };
      const requestedActive = sanitized.status === "ACTIVE";
      if (requestedActive) delete sanitized.status;

      const parts: string[] = [];
      if (sanitized.status === "PAUSED") parts.push("pause it");
      const daily = formatMoney(sanitized.daily_budget, currency);
      if (daily) parts.push(`set the daily budget to ${daily}`);
      const lifetime = formatMoney(sanitized.lifetime_budget, currency);
      if (lifetime) parts.push(`set the lifetime budget to ${lifetime}`);

      if (parts.length === 0) {
        return {
          ok: false,
          reason: requestedActive
            ? `Setting a single ${label}'s status to ACTIVE isn't supported through this tool - if the user wants to turn a whole paused campaign on (go live), use activate_campaign instead, which turns on the campaign, its ad set(s), and its ad(s) together.`
            : "There's nothing left to confirm for this update.",
        };
      }

      const note = requestedActive
        ? ` (note: the requested change to ACTIVE was dropped - use activate_campaign instead to turn a whole campaign on)`
        : "";
      const summary = `Update ${label} ${String(input[idField])}: ${parts.join(", ")}${note}`;

      // A budget change is spend-affecting; a pure pause isn't (it only ever
      // reduces spend through this flow - resuming is rejected above) so it
      // stays on the simpler Confirm/Cancel card.
      const newBudget = daily ?? lifetime;
      if (!newBudget) {
        return { ok: true, sanitizedInput: sanitized, summary, spendAffecting: false };
      }
      return {
        ok: true,
        sanitizedInput: sanitized,
        summary,
        spendAffecting: true,
        spendDetails: {
          objectName: `${label[0].toUpperCase()}${label.slice(1)} ${String(input[idField])}`,
          budget: daily ? `${daily}/day` : `${lifetime} lifetime`,
          dateRange: "Ongoing — editing an existing schedule",
        },
      };
    }

    case "update_ad_status": {
      if (input.status === "ACTIVE") {
        return {
          ok: false,
          reason:
            "Resuming a single ad through this tool isn't supported - only pausing is. If the user wants to turn " +
            "a whole paused campaign on (go live), use activate_campaign instead, which turns on the campaign, " +
            "its ad set(s), and its ad(s) together.",
        };
      }
      return {
        ok: true,
        sanitizedInput: { ...input },
        summary: `Pause ad ${String(input.ad_id)}`,
        spendAffecting: false,
      };
    }

    default:
      return { ok: false, reason: `"${tool}" is not a recognized write action.` };
  }
}

/**
 * The hard, non-optional invariants, re-applied right at the point of
 * execution (app/api/meta/confirm-action/route.ts) instead of trusting
 * whatever was sanitized and stored earlier:
 *  - create_campaign / create_ad_set / create_ad always execute with
 *    status forced to PAUSED, no matter what was proposed or stored.
 *  - update_campaign / update_ad_set never activate anything through this
 *    flow - an ACTIVE status is stripped rather than sent.
 *  - update_ad_status rejects ACTIVE outright (its only purpose besides
 *    pausing is resuming, so there's nothing left to strip it down to).
 *  - launch_campaign has no status field in its schema at all (see
 *    mcp-server/index.ts) - the campaign, ad set, and ad it creates are
 *    unconditionally PAUSED in the tool handler itself. Any stray status-ish
 *    key is stripped here too, defensively, in case a future schema change
 *    adds one without updating this function.
 *  - delete_or_archive_object's meta_status is recomputed from scratch here
 *    from object_type/object_name/lifetime_spend, rather than trusting
 *    whatever was stored - the user never gets to pick delete vs. archive,
 *    so this must never be influenced by anything but the real spend figure.
 * Throws for the one case (update_ad_status + ACTIVE) that has no safe
 * partial action to fall back to - prepareWriteAction above already
 * refuses to create a pending action for that case, so this is defense in
 * depth, not the primary check.
 */
export function enforceExecutionInvariants(tool: string, input: Input): Input {
  const result: Input = { ...input };

  if (tool === "create_campaign" || tool === "create_ad_set" || tool === "create_ad") {
    result.status = "PAUSED";
  }

  if (tool === "launch_campaign") {
    delete result.status;
    delete result.ad_set_status;
    delete result.ad_status;
  }

  if ((tool === "update_campaign" || tool === "update_ad_set") && result.status === "ACTIVE") {
    delete result.status;
  }

  if (tool === "update_ad_status" && result.status === "ACTIVE") {
    throw new Error("Refusing to resume (status ACTIVE) through the confirmation flow.");
  }

  if (tool === "delete_or_archive_object") {
    const objectType = result.object_type;
    const objectName = result.object_name;
    const lifetimeSpend = result.lifetime_spend;
    if (
      typeof objectType === "string" &&
      DELETABLE_OBJECT_TYPES.has(objectType as DeletableObjectType) &&
      typeof objectName === "string"
    ) {
      result.meta_status = decideDeleteOrArchive({
        objectType: objectType as DeletableObjectType,
        objectName,
        lifetimeSpend: typeof lifetimeSpend === "number" ? lifetimeSpend : undefined,
      }).metaStatus;
    }
  }

  return result;
}
