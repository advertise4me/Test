// Pure logic for point 2 of the Dec 2026 follow-up: deciding whether a
// delete request against a campaign/ad set/ad should actually delete it
// (Meta's DELETED status - permanent, can never be restored) or archive it
// instead (ARCHIVED - reversible, keeps its reporting history), and the
// confirmation card's fields for that decision.
//
// Meta's Graph API itself doesn't block setting status=DELETED based on an
// object's current state (PAUSED/ACTIVE) - delete and archive are both
// just a status change. The DELETED-is-permanent risk is the real one: an
// object that has spent real money has reporting history worth keeping
// recoverable, so this app only ever truly deletes an object confirmed to
// have spent nothing, and archives everything else (including when spend
// couldn't be confirmed at all) - see mcp-server/meta-client.ts's
// setObjectStatus for the actual Graph API call.
//
// No "server-only" import and no I/O - pure data shaping, unit tested in
// lib/__tests__/deleteCardFields.test.ts.

export type DeletableObjectType = "campaign" | "ad_set" | "ad";

export interface DeleteDecisionInput {
  objectType: DeletableObjectType;
  objectName: string;
  /** Lifetime spend in the ad account's currency minor unit, from get_insights. Undefined if insights couldn't be fetched - treated the same as "has spent" to stay on the safe side. */
  lifetimeSpend?: number;
}

export interface DeleteDecision {
  objectType: DeletableObjectType;
  objectName: string;
  /** True unless lifetimeSpend was confirmed to be exactly 0. */
  hasSpent: boolean;
  /** Undefined when spend couldn't be confirmed - the card says so rather than claiming a number. */
  lifetimeSpend?: number;
  /** What this app will actually do. */
  action: "delete" | "archive";
  /** The exact Meta status setObjectStatus will be called with. */
  metaStatus: "DELETED" | "ARCHIVED";
}

export function decideDeleteOrArchive(input: DeleteDecisionInput): DeleteDecision {
  const hasSpent = input.lifetimeSpend === undefined || input.lifetimeSpend > 0;
  return {
    objectType: input.objectType,
    objectName: input.objectName,
    hasSpent,
    lifetimeSpend: input.lifetimeSpend,
    action: hasSpent ? "archive" : "delete",
    metaStatus: hasSpent ? "ARCHIVED" : "DELETED",
  };
}

export interface DeleteCardFields {
  objectLabel: string;
  objectName: string;
  /** e.g. "This has spent $42.10." / "This hasn't spent any money." / "We couldn't confirm whether this has spent any money." */
  spendLabel: string;
  /** e.g. "permanently delete it" / "archive it (hide it, but keep its history so it can be found again)". */
  actionLabel: string;
  /** Always present, always says the action can't be undone - worded to match what action is actually taken. */
  warningLabel: string;
  action: "delete" | "archive";
}

const OBJECT_LABELS: Record<DeletableObjectType, string> = {
  campaign: "Campaign",
  ad_set: "Ad set",
  ad: "Ad",
};

function formatMoney(minorUnits: number, currency?: string): string {
  const value = (minorUnits / 100).toFixed(2);
  return currency ? `$${value} ${currency}` : `$${value}`;
}

function buildSpendLabel(decision: DeleteDecision, currency?: string): string {
  if (decision.lifetimeSpend === undefined) {
    return "We couldn't confirm whether this has spent any money, so it will be archived (not permanently deleted) to be safe.";
  }
  if (decision.lifetimeSpend === 0) {
    return "This hasn't spent any money.";
  }
  return `This has spent ${formatMoney(decision.lifetimeSpend, currency)}.`;
}

/**
 * Derives the delete confirmation card's fields directly from the decision
 * that will actually be applied - never a separate, independently-worded
 * description of the same action.
 */
export function deriveDeleteCardFields(decision: DeleteDecision, currency?: string): DeleteCardFields {
  const objectLabel = OBJECT_LABELS[decision.objectType];
  return {
    objectLabel,
    objectName: decision.objectName,
    spendLabel: buildSpendLabel(decision, currency),
    actionLabel:
      decision.action === "delete"
        ? "permanently delete it"
        : "archive it (hide it from your active lists, but keep its history so it can be found again)",
    warningLabel:
      decision.action === "delete"
        ? "This cannot be undone - once it's deleted, it cannot be restored."
        : "This isn't permanent - it keeps its performance history and stays available if you need to look it up later. It's archived instead of deleted because it has real history worth keeping.",
    action: decision.action,
  };
}
