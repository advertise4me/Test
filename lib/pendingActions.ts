import "server-only";
import { randomUUID } from "node:crypto";
import type { SpendDetails } from "@/lib/metaWriteGate";
import type { LaunchCardFields } from "@/lib/launchCardFields";
import type { BudgetMigrationCardFields } from "@/lib/budgetMigration";
import type { DeleteCardFields } from "@/lib/deleteCardFields";
import type { ActivateCampaignCardFields } from "@/lib/activateCampaignCardFields";

// Server-side store for Meta write-tool calls that are awaiting explicit UI
// confirmation (see app/api/chat/route.ts, which creates these instead of
// calling the Meta API directly, and app/api/meta/confirm-action/route.ts,
// which is the only place that ever executes one).
//
// In-memory Map, scoped to this server process. Simplification/known
// limitation: a restart or a scale-out to multiple instances loses pending
// actions. That's an acceptable tradeoff here because nothing unsafe
// happens when an action is lost - the stored action is the only thing that
// can cause a Meta API call, so losing it just means the confirmation link
// goes stale. The TTL below, plus the "expired, please ask again" response
// in the confirm-action route, is the fallback for that case rather than a
// durable multi-instance store.

export interface PendingAction {
  id: string;
  userId: string;
  tool: string;
  input: Record<string, unknown>;
  summary: string;
  createdAt: number;
  spendAffecting: boolean;
  spendDetails?: SpendDetails;
  /** The uploaded image's Meta image_hash, when this action carries one (create_ad_creative or launch_campaign) - surfaced so the UI can show a thumbnail alongside the confirmation. */
  imageHash?: string;
  /** Only set for launch_campaign - the 3-object bundle card's display fields. See components/ConfirmActionCard.tsx. */
  launchBundle?: LaunchCardFields;
  /** Only set for migrate_campaign_budget_to_ad_sets. See components/ConfirmActionCard.tsx. */
  migrationBundle?: BudgetMigrationCardFields;
  /** Only set for delete_or_archive_object. See components/ConfirmActionCard.tsx. */
  deleteBundle?: DeleteCardFields;
  /** Only set for activate_campaign. See components/ConfirmActionCard.tsx. */
  activateBundle?: ActivateCampaignCardFields;
}

const TTL_MS = 10 * 60 * 1000; // 10 minutes

const store = new Map<string, PendingAction>();

function sweepExpired(): void {
  const now = Date.now();
  for (const [id, action] of store) {
    if (now - action.createdAt > TTL_MS) store.delete(id);
  }
}

/** Records a proposed write action and returns it with a fresh id. */
export function createPendingAction(
  userId: string,
  tool: string,
  input: Record<string, unknown>,
  summary: string,
  spendAffecting: boolean,
  spendDetails?: SpendDetails,
  imageHash?: string,
  launchBundle?: LaunchCardFields,
  migrationBundle?: BudgetMigrationCardFields,
  deleteBundle?: DeleteCardFields,
  activateBundle?: ActivateCampaignCardFields,
): PendingAction {
  sweepExpired();
  const action: PendingAction = {
    id: randomUUID(),
    userId,
    tool,
    input,
    summary,
    createdAt: Date.now(),
    spendAffecting,
    spendDetails,
    imageHash,
    launchBundle,
    migrationBundle,
    deleteBundle,
    activateBundle,
  };
  store.set(action.id, action);
  return action;
}

/** Looks up a pending action without removing it. Returns undefined if missing or expired. */
export function getPendingAction(id: string): PendingAction | undefined {
  const action = store.get(id);
  if (!action) return undefined;
  if (Date.now() - action.createdAt > TTL_MS) {
    store.delete(id);
    return undefined;
  }
  return action;
}

/**
 * Looks up and removes a pending action in one step, so it can only ever be
 * executed once. Use this right before calling the Meta API for it.
 */
export function consumePendingAction(id: string): PendingAction | undefined {
  const action = getPendingAction(id);
  if (action) store.delete(id);
  return action;
}

/** Discards a pending action (e.g. the user cancelled it). No-op if already gone. */
export function discardPendingAction(id: string): void {
  store.delete(id);
}

/**
 * All non-expired pending action ids currently stored for a user, oldest
 * first. Used to find whatever a brand-new proposal this same turn is about
 * to supersede - see supersedePendingActionsForUser below.
 */
export function listPendingActionIdsForUser(userId: string): string[] {
  sweepExpired();
  const ids: string[] = [];
  for (const action of store.values()) {
    if (action.userId === userId) ids.push(action.id);
  }
  return ids;
}

/**
 * Discards every pending action for a user except the ones just created,
 * so an older, now-superseded review card can never be approved (or
 * mistakenly reported as still-pending) once a newer one replaces it in the
 * conversation. Call once per chat turn, after creating this turn's new
 * action(s) - not from inside createPendingAction itself, since several
 * actions proposed together in the same turn (e.g. two separate pauses) are
 * siblings, not supersessions of one another.
 */
export function supersedePendingActionsForUser(userId: string, keepIds: Iterable<string>): void {
  const keep = new Set(keepIds);
  for (const id of listPendingActionIdsForUser(userId)) {
    if (!keep.has(id)) store.delete(id);
  }
}
