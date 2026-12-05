// Pure logic for moving an existing campaign's budget down to its ad sets
// (point 1 of the Dec 2026 follow-up: some older campaigns were built with
// the pre-fix budget-at-campaign-level behavior, or Meta's own "Advantage
// campaign budget" default, and need it moved to the ad-set level). See
// mcp-server/meta-client.ts's migrateCampaignBudgetToAdSets for the actual
// Graph API call (Meta's adset_budgets parameter) this plan feeds.
//
// No "server-only" import and no I/O - pure data shaping, unit tested in
// lib/__tests__/budgetMigration.test.ts. Same "one source of truth for both
// the chat's words and the confirmation card" rule as lib/launchCardFields.ts:
// the card's fields are derived from the exact plan that will be sent to Meta,
// never restated independently.

export interface AdSetForMigration {
  id: string;
  name: string;
}

export interface CampaignBudgetForMigration {
  name: string;
  /** Exactly one of these must be set - whichever budget type the campaign currently carries. */
  dailyBudget?: number;
  lifetimeBudget?: number;
}

export interface BudgetMigrationAllocation {
  adSetId: string;
  adSetName: string;
  /** In the ad account's currency minor unit, e.g. cents for USD. */
  amount: number;
}

export interface BudgetMigrationPlan {
  campaignName: string;
  budgetType: "daily" | "lifetime";
  /** The campaign's current total - unchanged by the migration, just moved. */
  totalBudget: number;
  allocations: BudgetMigrationAllocation[];
}

/**
 * Splits a campaign's current budget evenly across its ad sets (the
 * remainder, if the total doesn't divide evenly, goes to the first ad set so
 * the sum always matches the original total exactly - never more, never
 * less). Throws for the two cases there's nothing sensible to build: no ad
 * sets to move the budget to, or the campaign doesn't actually have a
 * campaign-level budget to move.
 */
export function buildBudgetMigrationPlan(
  campaign: CampaignBudgetForMigration,
  adSets: AdSetForMigration[],
): BudgetMigrationPlan {
  if (adSets.length === 0) {
    throw new Error("This campaign has no ad sets to move the budget to.");
  }
  if (campaign.dailyBudget !== undefined && campaign.lifetimeBudget !== undefined) {
    throw new Error("A campaign can't have both a daily and a lifetime budget set at once.");
  }
  const budgetType: "daily" | "lifetime" = campaign.dailyBudget !== undefined ? "daily" : "lifetime";
  const total = budgetType === "daily" ? campaign.dailyBudget : campaign.lifetimeBudget;
  if (total === undefined) {
    throw new Error("This campaign doesn't have a campaign-level budget to move - there's nothing to migrate.");
  }

  const share = Math.floor(total / adSets.length);
  const remainder = total - share * adSets.length;
  const allocations: BudgetMigrationAllocation[] = adSets.map((adSet, index) => ({
    adSetId: adSet.id,
    adSetName: adSet.name,
    amount: share + (index === 0 ? remainder : 0),
  }));

  return { campaignName: campaign.name, budgetType, totalBudget: total, allocations };
}

/** The exact Graph API allocation shape (mcp-server/meta-client.ts's AdSetBudgetAllocation), derived from the plan - never recomputed separately. */
export function planToApiAllocations(
  plan: BudgetMigrationPlan,
): Array<{ adSetId: string; dailyBudget?: number; lifetimeBudget?: number }> {
  return plan.allocations.map((allocation) =>
    plan.budgetType === "daily"
      ? { adSetId: allocation.adSetId, dailyBudget: allocation.amount }
      : { adSetId: allocation.adSetId, lifetimeBudget: allocation.amount },
  );
}

export interface BudgetMigrationCardFields {
  campaignName: string;
  /** e.g. "$50.00/day total" or "$700.00 total". */
  totalBudgetLabel: string;
  /** One line per ad set, e.g. ["Weekday Bookings: $25.00/day", "Weekend Bookings: $25.00/day"]. */
  allocationLabels: string[];
}

function formatMoney(minorUnits: number, currency?: string): string {
  const value = (minorUnits / 100).toFixed(2);
  return currency ? `$${value} ${currency}` : `$${value}`;
}

/**
 * Derives the confirmation card's fields directly from the plan that will
 * actually be sent to Meta - see lib/launchCardFields.ts for why this
 * matters (the chat's spoken summary and the card must be structurally
 * incapable of disagreeing).
 */
export function deriveBudgetMigrationCardFields(plan: BudgetMigrationPlan, currency?: string): BudgetMigrationCardFields {
  const suffix = plan.budgetType === "daily" ? "/day" : " total";
  return {
    campaignName: plan.campaignName,
    totalBudgetLabel: `${formatMoney(plan.totalBudget, currency)}${suffix}`,
    allocationLabels: plan.allocations.map(
      (allocation) => `${allocation.adSetName}: ${formatMoney(allocation.amount, currency)}${suffix}`,
    ),
  };
}
