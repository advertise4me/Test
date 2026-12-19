import { isCampaignGoal, type CampaignGoal } from "@/lib/campaignPresets";

export interface StepsSpec {
  title?: string;
  steps: string[];
}

/** Parsed ```campaign_form fenced block - whatever partial details Claude already gathered before handing off to the widget (new-campaign-widget spec, section 3). Every field is optional; an empty object is valid. */
export interface CampaignFormSpec {
  goal?: CampaignGoal;
  dailyBudget?: number;
  city?: string;
  radiusMiles?: number;
}

export interface ConfirmActionSpendDetails {
  objectName: string;
  budget: string;
  dateRange: string;
}

/** The launch_campaign bundle card's display fields - see lib/launchCardFields.ts, which is the only place that derives them (directly from the real payload, never from model-generated text). */
export interface ConfirmActionLaunchBundle {
  campaignName: string;
  objective: string;
  adSetName: string;
  budgetLabel: string;
  dateRangeLabel: string;
  targetingSummary: string;
  creativeSummary: string;
}

/** The migrate_campaign_budget_to_ad_sets bundle card's display fields - see lib/budgetMigration.ts. */
export interface ConfirmActionMigrationBundle {
  campaignName: string;
  totalBudgetLabel: string;
  allocationLabels: string[];
}

/** The delete_or_archive_object card's display fields - see lib/deleteCardFields.ts. */
export interface ConfirmActionDeleteBundle {
  objectLabel: string;
  objectName: string;
  spendLabel: string;
  actionLabel: string;
  warningLabel: string;
  action: "delete" | "archive";
}

/** The activate_campaign card's display fields - see lib/activateCampaignCardFields.ts. */
export interface ConfirmActionActivateBundle {
  campaignName: string;
  budgetLabel: string;
}

export interface ConfirmAction {
  id: string;
  tool: string;
  summary: string;
  spendAffecting: boolean;
  spendDetails?: ConfirmActionSpendDetails;
  /** The uploaded image's Meta image_hash, when this proposed action includes one - lets the UI show a thumbnail. */
  imageHash?: string;
  /** Only set for launch_campaign - shows the richer 3-object bundle card instead of the simpler spend-approval card. */
  launchBundle?: ConfirmActionLaunchBundle;
  /** Only set for migrate_campaign_budget_to_ad_sets - shows the budget-migration bundle card. */
  migrationBundle?: ConfirmActionMigrationBundle;
  /** Only set for delete_or_archive_object - shows the delete/archive confirmation card. */
  deleteBundle?: ConfirmActionDeleteBundle;
  /** Only set for activate_campaign - shows the "turn this campaign on" confirmation card. */
  activateBundle?: ConfirmActionActivateBundle;
}

export interface UploadConfirmed {
  filename: string;
  imageHash: string;
}

export interface ParsedAssistantContent {
  text: string;
  suggestions?: string[];
  steps?: StepsSpec;
  confirmActions?: ConfirmAction[];
  /** True when the assistant called request_creative_upload this turn - the UI should show the inline upload control. */
  requestUpload?: boolean;
  /** Present when the assistant handed off to the new-campaign widget (see the ```campaign_form fence in the chat system prompt). */
  campaignForm?: CampaignFormSpec;
}

export function extractFencedBlock(source: string, language: string): { raw: string; body: string } | null {
  const pattern = new RegExp("```" + language + "\\n([\\s\\S]*?)```", "i");
  const match = source.match(pattern);
  if (!match) return null;
  return { raw: match[0], body: match[1].trim() };
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isStepsSpec(value: unknown): value is StepsSpec {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (v.title !== undefined && typeof v.title !== "string") return false;
  return isStringArray(v.steps) && v.steps.length > 0;
}

function isConfirmActionSpendDetails(value: unknown): value is ConfirmActionSpendDetails {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.objectName === "string" && typeof v.budget === "string" && typeof v.dateRange === "string";
}

function isConfirmActionLaunchBundle(value: unknown): value is ConfirmActionLaunchBundle {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.campaignName === "string" &&
    typeof v.objective === "string" &&
    typeof v.adSetName === "string" &&
    typeof v.budgetLabel === "string" &&
    typeof v.dateRangeLabel === "string" &&
    typeof v.targetingSummary === "string" &&
    typeof v.creativeSummary === "string"
  );
}

function isConfirmActionMigrationBundle(value: unknown): value is ConfirmActionMigrationBundle {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.campaignName === "string" &&
    typeof v.totalBudgetLabel === "string" &&
    isStringArray(v.allocationLabels)
  );
}

function isConfirmActionDeleteBundle(value: unknown): value is ConfirmActionDeleteBundle {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.objectLabel === "string" &&
    typeof v.objectName === "string" &&
    typeof v.spendLabel === "string" &&
    typeof v.actionLabel === "string" &&
    typeof v.warningLabel === "string" &&
    (v.action === "delete" || v.action === "archive")
  );
}

function isConfirmActionActivateBundle(value: unknown): value is ConfirmActionActivateBundle {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.campaignName === "string" && typeof v.budgetLabel === "string";
}

function isConfirmAction(value: unknown): value is ConfirmAction {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || typeof v.tool !== "string" || typeof v.summary !== "string") return false;
  if (typeof v.spendAffecting !== "boolean") return false;
  if (v.spendDetails !== undefined && !isConfirmActionSpendDetails(v.spendDetails)) return false;
  if (v.imageHash !== undefined && typeof v.imageHash !== "string") return false;
  if (v.launchBundle !== undefined && !isConfirmActionLaunchBundle(v.launchBundle)) return false;
  if (v.migrationBundle !== undefined && !isConfirmActionMigrationBundle(v.migrationBundle)) return false;
  if (v.deleteBundle !== undefined && !isConfirmActionDeleteBundle(v.deleteBundle)) return false;
  if (v.activateBundle !== undefined && !isConfirmActionActivateBundle(v.activateBundle)) return false;
  return true;
}

function isConfirmActionArray(value: unknown): value is ConfirmAction[] {
  return Array.isArray(value) && value.length > 0 && value.every(isConfirmAction);
}

function isCampaignFormSpec(value: unknown): value is CampaignFormSpec {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (v.goal !== undefined && !isCampaignGoal(v.goal)) return false;
  if (v.dailyBudget !== undefined && (typeof v.dailyBudget !== "number" || v.dailyBudget <= 0)) return false;
  if (v.city !== undefined && typeof v.city !== "string") return false;
  if (v.radiusMiles !== undefined && (typeof v.radiusMiles !== "number" || v.radiusMiles <= 0)) return false;
  return true;
}

function isUploadConfirmed(value: unknown): value is UploadConfirmed {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.filename === "string" && typeof v.imageHash === "string";
}

/** Parses the ```upload_confirmed fenced JSON block a "system"-role chat turn carries (see app/(dashboard)/chat/page.tsx), e.g. for showing a thumbnail next to it. Returns undefined if absent or malformed. */
export function parseUploadConfirmedBlock(content: string): UploadConfirmed | undefined {
  const block = extractFencedBlock(content, "upload_confirmed");
  if (!block) return undefined;
  try {
    const parsed = JSON.parse(block.body);
    return isUploadConfirmed(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Pulls the ```suggestions and ```steps fenced JSON blocks (per the chat
 * system prompt's convention) out of a raw assistant message, returning the
 * remaining prose plus whatever parsed cleanly. Malformed blocks are
 * dropped silently rather than surfaced as errors.
 */
export function parseAssistantContent(raw: string): ParsedAssistantContent {
  let text = raw;
  let suggestions: string[] | undefined;
  let steps: StepsSpec | undefined;
  let confirmActions: ConfirmAction[] | undefined;

  const suggestionsBlock = extractFencedBlock(text, "suggestions");
  if (suggestionsBlock) {
    text = text.replace(suggestionsBlock.raw, "");
    try {
      const parsed = JSON.parse(suggestionsBlock.body);
      if (isStringArray(parsed) && parsed.length > 0) {
        suggestions = parsed.slice(0, 3);
      }
    } catch {
      // malformed - silently drop
    }
  }

  const stepsBlock = extractFencedBlock(text, "steps");
  if (stepsBlock) {
    text = text.replace(stepsBlock.raw, "");
    try {
      const parsed = JSON.parse(stepsBlock.body);
      if (isStepsSpec(parsed)) {
        steps = parsed;
      }
    } catch {
      // malformed - silently drop
    }
  }

  const confirmActionsBlock = extractFencedBlock(text, "confirm_actions");
  if (confirmActionsBlock) {
    text = text.replace(confirmActionsBlock.raw, "");
    try {
      const parsed = JSON.parse(confirmActionsBlock.body);
      if (isConfirmActionArray(parsed)) {
        confirmActions = parsed;
      }
    } catch {
      // malformed - silently drop
    }
  }

  let requestUpload: boolean | undefined;
  const requestUploadBlock = extractFencedBlock(text, "request_upload");
  if (requestUploadBlock) {
    text = text.replace(requestUploadBlock.raw, "");
    requestUpload = true;
  }

  let campaignForm: CampaignFormSpec | undefined;
  const campaignFormBlock = extractFencedBlock(text, "campaign_form");
  if (campaignFormBlock) {
    text = text.replace(campaignFormBlock.raw, "");
    try {
      const parsed = JSON.parse(campaignFormBlock.body);
      if (isCampaignFormSpec(parsed)) {
        campaignForm = parsed;
      }
    } catch {
      // malformed - silently drop
    }
  }

  return { text: text.trim(), suggestions, steps, confirmActions, requestUpload, campaignForm };
}
