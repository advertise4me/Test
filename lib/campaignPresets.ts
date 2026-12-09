// Deterministic goal -> Meta-field mapping for the new-campaign widget
// (new-campaign-widget spec, section 3, step 1 "Goal"). Pure lookup table,
// no LLM involved - CampaignWidget uses this to know what to actually send
// once the real launch endpoint exists (Phase 6); for now it only drives the
// plain-language summary on the Review step.
//
// Deliberately redefines its own literal types instead of importing from
// mcp-server/meta-client.ts - that module is never imported by Next.js route
// handlers or client components (see its own file header), only by the
// local MCP server subprocess.

export type CampaignGoal = "calls" | "leads" | "website" | "messages";

export type CampaignObjective =
  | "OUTCOME_LEADS"
  | "OUTCOME_TRAFFIC"
  | "OUTCOME_ENGAGEMENT";

export type OptimizationGoal = "LEAD_GENERATION" | "LANDING_PAGE_VIEWS" | "CONVERSATIONS";

export type BillingEvent = "IMPRESSIONS" | "LINK_CLICKS";

export type DestinationType = "call" | "form" | "website" | "messenger";

export interface CampaignGoalPreset {
  goal: CampaignGoal;
  /** Chip label shown on the widget's Goal step. */
  label: string;
  objective: CampaignObjective;
  optimizationGoal: OptimizationGoal;
  billingEvent: BillingEvent;
  ctaType: string;
  destinationType: DestinationType;
}

const PRESETS: Record<CampaignGoal, CampaignGoalPreset> = {
  calls: {
    goal: "calls",
    label: "Get calls",
    objective: "OUTCOME_LEADS",
    optimizationGoal: "LEAD_GENERATION",
    billingEvent: "IMPRESSIONS",
    ctaType: "CALL_NOW",
    destinationType: "call",
  },
  leads: {
    goal: "leads",
    label: "Get leads/form",
    objective: "OUTCOME_LEADS",
    optimizationGoal: "LEAD_GENERATION",
    billingEvent: "IMPRESSIONS",
    ctaType: "SIGN_UP",
    destinationType: "form",
  },
  website: {
    goal: "website",
    label: "Website visits",
    objective: "OUTCOME_TRAFFIC",
    optimizationGoal: "LANDING_PAGE_VIEWS",
    billingEvent: "IMPRESSIONS",
    ctaType: "LEARN_MORE",
    destinationType: "website",
  },
  messages: {
    goal: "messages",
    label: "Messages",
    objective: "OUTCOME_ENGAGEMENT",
    optimizationGoal: "CONVERSATIONS",
    billingEvent: "IMPRESSIONS",
    ctaType: "MESSAGE_PAGE",
    destinationType: "messenger",
  },
};

/** Every goal preset, in the fixed order the Goal step's chips are shown. */
export const CAMPAIGN_GOALS: CampaignGoalPreset[] = [
  PRESETS.calls,
  PRESETS.leads,
  PRESETS.website,
  PRESETS.messages,
];

export function getCampaignGoalPreset(goal: CampaignGoal): CampaignGoalPreset {
  return PRESETS[goal];
}

export function isCampaignGoal(value: unknown): value is CampaignGoal {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(PRESETS, value);
}

// --- Budget step (step 3) ---------------------------------------------------
// Simple rule-based suggested daily-budget chips by business category - a
// stand-in for the real AI draft call (a later phase), not a Meta API
// requirement. Unmatched/unknown categories fall back to DEFAULT_BUDGET_CHIPS.

const DEFAULT_BUDGET_CHIPS: number[] = [10, 20, 35, 50];

const BUDGET_CHIPS_BY_CATEGORY: Record<string, number[]> = {
  restaurant: [15, 25, 40],
  "home services": [20, 35, 60],
  retail: [10, 20, 35],
  "professional services": [20, 30, 50],
};

/**
 * Suggested daily-budget chips (USD) for the Budget step, looked up by the
 * client's BusinessProfile.category (case-insensitive, trimmed). Returns
 * DEFAULT_BUDGET_CHIPS when category is null/blank or not in the table.
 */
export function getBudgetSuggestions(category: string | null | undefined): number[] {
  if (!category) return DEFAULT_BUDGET_CHIPS;
  const key = category.trim().toLowerCase();
  return BUDGET_CHIPS_BY_CATEGORY[key] ?? DEFAULT_BUDGET_CHIPS;
}
