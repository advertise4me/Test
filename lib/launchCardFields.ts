// Point 7 of the Dec 2026 campaign-launch bug fix: every field the "Review
// before you launch" card shows must come directly from the actual
// constructed Meta API request payload about to be sent - never from text
// the model generated independently - so the chat's spoken explanation and
// the card are structurally incapable of disagreeing (the real bug: chat
// said "$70 total, ending Dec 12" while the card said "Starts today, no end
// date" and "No budget set here").
//
// No "server-only" import and no I/O - pure data shaping, unit tested in
// lib/__tests__/launchCardFields.test.ts.

import { formatShortDate } from "@/lib/campaignScheduling";

/** The exact, final shape of the three Meta API calls launch_campaign will make - see mcp-server/meta-client.ts's launchCampaignBundle and lib/metaWriteGate.ts's prepareWriteAction("launch_campaign", ...), which is the only place that builds one of these. */
export interface LaunchCampaignPayload {
  name: string;
  objective: string;
  special_ad_categories?: string[];

  ad_set_name: string;
  optimization_goal: string;
  billing_event?: string;
  countries?: string[];
  custom_locations?: Array<{ latitude: number; longitude: number; radius: number; distance_unit?: string }>;
  age_min?: number;
  age_max?: number;
  genders?: Array<1 | 2>;
  /** Present XOR lifetime_budget - never both (Meta rejects a budget set on both the campaign and the ad set; this tool only ever sets it at the ad set level). */
  daily_budget?: number;
  lifetime_budget?: number;
  /** Required alongside lifetime_budget. Computed by computeFixedDurationSchedule - never set directly from model-generated text. */
  end_time?: string;
  /** Informational only - never sent to Meta (Meta defaults an ad set's start to its own creation time to avoid "start_time in the past" rejections). Used solely so the card can show a real start date. */
  start_time: string;

  ad_name: string;
  link: string;
  message: string;
  headline?: string;
  call_to_action?: string;
  image_hash: string;
}

export interface LaunchCardFields {
  campaignName: string;
  objective: string;
  adSetName: string;
  /** e.g. "$70.00 total (ad set level)" or "$20.00/day (ad set level)". */
  budgetLabel: string;
  /** e.g. "Starts Dec 5, 2026, ends Dec 12, 2026 (7 days)" or "Starts Dec 5, 2026, no end date - runs until paused". */
  dateRangeLabel: string;
  /** e.g. "South Bay radius, ages 30-65" or "No targeting restrictions (everyone)". */
  targetingSummary: string;
  /** e.g. "Headline: \"Read it this weekend\" - button: Shop now". */
  creativeSummary: string;
}

function formatMoney(minorUnits: number, currency?: string): string {
  const value = (minorUnits / 100).toFixed(2);
  return currency ? `$${value} ${currency}` : `$${value}`;
}

function titleCase(value: string): string {
  return value
    .toLowerCase()
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function buildTargetingSummary(payload: LaunchCampaignPayload): string {
  const parts: string[] = [];
  if (payload.countries?.length) parts.push(`countries: ${payload.countries.join(", ")}`);
  if (payload.custom_locations?.length) {
    parts.push(
      `${payload.custom_locations.length} custom location${payload.custom_locations.length === 1 ? "" : "s"}`,
    );
  }
  if (typeof payload.age_min === "number" || typeof payload.age_max === "number") {
    parts.push(`ages ${payload.age_min ?? 13}-${payload.age_max ?? 65}`);
  }
  if (payload.genders?.length) {
    parts.push(`genders: ${payload.genders.map((g) => (g === 1 ? "male" : "female")).join(", ")}`);
  }
  return parts.length ? parts.join(", ") : "No targeting restrictions (everyone)";
}

function buildBudgetLabel(payload: LaunchCampaignPayload, currency?: string): string {
  if (typeof payload.lifetime_budget === "number") {
    return `${formatMoney(payload.lifetime_budget, currency)} total (ad set level)`;
  }
  if (typeof payload.daily_budget === "number") {
    return `${formatMoney(payload.daily_budget, currency)}/day (ad set level)`;
  }
  return "No budget set (uses the campaign's budget)";
}

function buildDateRangeLabel(payload: LaunchCampaignPayload): string {
  const start = formatShortDate(payload.start_time);
  if (!payload.end_time) {
    return `Starts ${start}, no end date - runs until paused`;
  }
  const end = formatShortDate(payload.end_time);
  const days = Math.round(
    (new Date(payload.end_time).getTime() - new Date(payload.start_time).getTime()) / (24 * 60 * 60 * 1000),
  );
  return `Starts ${start}, ends ${end} (${days} day${days === 1 ? "" : "s"})`;
}

function buildCreativeSummary(payload: LaunchCampaignPayload): string {
  const headline = payload.headline ? `Headline: "${payload.headline}" - ` : "";
  const cta = payload.call_to_action ? ` - button: ${titleCase(payload.call_to_action)}` : "";
  return `${headline}"${payload.message}"${cta}`;
}

/**
 * Derives every value the confirmation card shows directly from the payload
 * that will actually be sent to Meta - no field here is independently
 * restated or recomputed from model text.
 */
export function deriveLaunchCardFields(payload: LaunchCampaignPayload, currency?: string): LaunchCardFields {
  return {
    campaignName: payload.name,
    objective: titleCase(payload.objective.replace(/^OUTCOME_/, "")),
    adSetName: payload.ad_set_name,
    budgetLabel: buildBudgetLabel(payload, currency),
    dateRangeLabel: buildDateRangeLabel(payload),
    targetingSummary: buildTargetingSummary(payload),
    creativeSummary: buildCreativeSummary(payload),
  };
}
