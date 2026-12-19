"use client";

import { useState } from "react";
import { AlertTriangle, DollarSign } from "lucide-react";
import type { ConfirmAction } from "@/lib/parseAssistantContent";
import { dashboardIconStrokeWidth } from "@/lib/theme/dashboard";

export type ActionResolution =
  | { status: "confirmed"; detail: string }
  | { status: "cancelled"; detail?: string }
  | { status: "error"; detail: string }
  // launch_campaign only: part of the bundle succeeded before something
  // failed (see app/api/meta/confirm-action/route.ts's
  // handleLaunchCampaignResult). retryActionId, when present, points at a
  // fresh pending action that resumes from whatever already succeeded -
  // never silently abandons a half-built campaign.
  | { status: "partial_failure"; detail: string; retryActionId?: string };

/**
 * The confirmation gate's UI surface: a distinct card (never a plain text
 * bubble) for a Meta write action the model has proposed but not yet run.
 * Nothing on the account changes until Confirm is pressed here - see
 * app/api/meta/confirm-action/route.ts, the only route that actually calls
 * Meta for one of these.
 */
export default function ConfirmActionCard({
  action,
  resolution,
  onResolve,
  previewUrl,
  superseded = false,
}: {
  action: ConfirmAction;
  resolution?: ActionResolution;
  onResolve: (id: string, resolution: ActionResolution) => void;
  /** A thumbnail for action.imageHash, if the uploaded image is still available in this browser session. */
  previewUrl?: string;
  /**
   * True when a newer review card has since replaced this one (the
   * conversation moved on and proposed something else before this card was
   * confirmed or cancelled) - see app/(dashboard)/chat/page.tsx, which is the
   * only caller that sets this. The matching pending action was already
   * discarded server-side (lib/pendingActions.ts's
   * supersedePendingActionsForUser), so Confirm/Cancel would just fail with
   * "expired or already handled" - showing that error only after a click
   * would be confusing, so a superseded, still-unresolved card renders as
   * plainly replaced instead of as a live form.
   */
  superseded?: boolean;
}) {
  const [working, setWorking] = useState<"confirm" | "cancel" | null>(null);
  // Which pending-action id the next request targets - starts as this
  // card's own id, but moves to the retry action a partial_failure hands
  // back, so "Retry remaining step(s)" / "Cancel the rest" act on that one
  // instead (see app/api/meta/confirm-action/route.ts's
  // handleLaunchCampaignResult). onResolve is still always keyed by the
  // original action.id, so the chat page's "is there an unresolved action"
  // check keeps working.
  const [activeId, setActiveId] = useState(action.id);
  const resolved = resolution?.status === "confirmed" || resolution?.status === "cancelled" || resolution?.status === "error";

  async function send(decision: "confirm" | "cancel") {
    if (working || resolved) return;
    setWorking(decision);
    try {
      const res = await fetch("/api/meta/confirm-action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: activeId, decision }),
      });
      const data = await res.json();
      if (!res.ok) {
        onResolve(action.id, { status: "error", detail: data.error || "Something went wrong." });
        return;
      }
      if (data.status === "partial_failure") {
        if (data.retryActionId) setActiveId(data.retryActionId);
        onResolve(action.id, { status: "partial_failure", detail: data.detail || "Something was left unfinished.", retryActionId: data.retryActionId });
      } else if (decision === "cancel") {
        onResolve(action.id, { status: "cancelled", detail: data.detail });
      } else {
        onResolve(action.id, { status: "confirmed", detail: data.detail || "Done." });
      }
    } catch {
      onResolve(action.id, { status: "error", detail: "Network error - please try again." });
    } finally {
      setWorking(null);
    }
  }

  if (resolution?.status === "confirmed") {
    return (
      <div
        className="mt-2 rounded-[var(--db-radius-card)] p-4 text-sm"
        style={{ background: "var(--db-success-bg)", color: "var(--db-success-text)" }}
      >
        ✅ {resolution.detail}
      </div>
    );
  }
  if (resolution?.status === "cancelled") {
    return (
      <div
        className="mt-2 rounded-[var(--db-radius-card)] p-4 text-sm"
        style={{
          background: "var(--db-surface)",
          border: "var(--db-border-width) solid var(--db-border)",
          color: "var(--db-text-secondary)",
        }}
      >
        {resolution.detail ?? "Cancelled - nothing was changed on your Meta account."}
      </div>
    );
  }
  if (resolution?.status === "partial_failure") {
    return (
      <div
        className="mt-2 rounded-[var(--db-radius-card)] p-[var(--db-card-padding)]"
        style={{ background: "var(--db-surface)", border: "var(--db-border-width) solid var(--db-warning-bg)" }}
      >
        <div className="mb-3 flex items-start gap-2 text-sm" style={{ color: "var(--db-warning-text)" }}>
          <AlertTriangle size={16} strokeWidth={dashboardIconStrokeWidth} className="mt-0.5 shrink-0" />
          <span>{resolution.detail}</span>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => send("confirm")}
            disabled={working !== null}
            className="rounded-[var(--db-radius-pill)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            style={{ background: "var(--db-accent)" }}
          >
            {working === "confirm" ? "Retrying…" : "Retry remaining step(s)"}
          </button>
          <button
            type="button"
            onClick={() => send("cancel")}
            disabled={working !== null}
            className="rounded-[var(--db-radius-pill)] px-4 py-2 text-sm font-medium disabled:opacity-50"
            style={{
              background: "var(--db-surface-2)",
              color: "var(--db-text-primary)",
              border: "var(--db-border-width) solid var(--db-border)",
            }}
          >
            {working === "cancel" ? "Stopping…" : "Stop here"}
          </button>
        </div>
      </div>
    );
  }
  if (resolution?.status === "error") {
    return (
      <div
        className="mt-2 rounded-[var(--db-radius-card)] p-4 text-sm"
        style={{ background: "var(--db-danger-bg)", color: "var(--db-danger-text)" }}
      >
        ⚠️ {resolution.detail}
      </div>
    );
  }

  // Never confirmed or cancelled here, but the conversation has since moved
  // on to a newer proposal - show that plainly instead of a form whose
  // buttons would just fail server-side.
  if (superseded) {
    return (
      <div
        className="mt-2 rounded-[var(--db-radius-card)] p-4 text-sm"
        style={{
          background: "var(--db-surface-2)",
          border: "var(--db-border-width) dashed var(--db-border)",
          color: "var(--db-text-secondary)",
        }}
      >
        Replaced by a newer request further down - this one is no longer valid to approve.
      </div>
    );
  }

  // launch_campaign proposes 3 objects (campaign + ad set + ad) at once -
  // one card for the whole bundle, one Confirm/Cancel, instead of 3
  // separate approvals. Every field below is action.launchBundle, which the
  // server derived directly from the actual payload it will send to Meta
  // (lib/launchCardFields.ts) - never restated independently here, so this
  // card and whatever the chat said about the same proposal can't disagree.
  if (action.launchBundle) {
    const { campaignName, objective, adSetName, budgetLabel, dateRangeLabel, targetingSummary, creativeSummary } =
      action.launchBundle;
    return (
      <div
        className="mt-2 rounded-[var(--db-radius-card)] p-[var(--db-card-padding)]"
        style={{ background: "var(--db-surface)", border: "var(--db-border-width) solid var(--db-warning-bg)" }}
      >
        <div className="mb-3 flex items-center gap-2">
          <AlertTriangle size={18} strokeWidth={dashboardIconStrokeWidth} color="var(--db-warning-text)" />
          <p className="text-[15px] font-semibold" style={{ color: "var(--db-text-primary)" }}>
            Review before you launch
          </p>
        </div>

        {previewUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- a transient blob: preview, not an optimizable remote asset
          <img src={previewUrl} alt="" className="mb-3 h-28 w-full rounded-[var(--db-radius-card)] object-cover" />
        )}

        <dl className="mb-3 space-y-1.5 text-[14px]">
          <div className="flex justify-between gap-3">
            <dt style={{ color: "var(--db-text-secondary)" }}>Campaign</dt>
            <dd className="text-right font-medium" style={{ color: "var(--db-text-primary)" }}>
              {campaignName} ({objective})
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt style={{ color: "var(--db-text-secondary)" }}>Ad set</dt>
            <dd className="text-right font-medium" style={{ color: "var(--db-text-primary)" }}>
              {adSetName}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt style={{ color: "var(--db-text-secondary)" }}>Budget</dt>
            <dd className="text-right font-medium" style={{ color: "var(--db-text-primary)" }}>
              {budgetLabel}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt style={{ color: "var(--db-text-secondary)" }}>Date range</dt>
            <dd className="text-right font-medium" style={{ color: "var(--db-text-primary)" }}>
              {dateRangeLabel}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt style={{ color: "var(--db-text-secondary)" }}>Targeting</dt>
            <dd className="text-right font-medium" style={{ color: "var(--db-text-primary)" }}>
              {targetingSummary}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt style={{ color: "var(--db-text-secondary)" }}>Ad</dt>
            <dd className="text-right font-medium" style={{ color: "var(--db-text-primary)" }}>
              {creativeSummary}
            </dd>
          </div>
        </dl>

        <div
          className="mb-3 flex items-start gap-2 rounded-[var(--db-radius-pill)] p-3 text-[13px] font-semibold"
          style={{ background: "var(--db-warning-bg)", color: "var(--db-warning-text)" }}
        >
          <DollarSign size={16} strokeWidth={dashboardIconStrokeWidth} className="mt-0.5 shrink-0" />
          <span>This creates all 3 pieces above and will spend money on your Meta ad account, billed to you by Meta.</span>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => send("confirm")}
            disabled={working !== null}
            className="rounded-[var(--db-radius-pill)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            style={{ background: "var(--db-accent)" }}
          >
            {working === "confirm" ? "Approving…" : "Approve & launch"}
          </button>
          <button
            type="button"
            onClick={() => send("cancel")}
            disabled={working !== null}
            className="rounded-[var(--db-radius-pill)] px-4 py-2 text-sm font-medium disabled:opacity-50"
            style={{
              background: "var(--db-surface-2)",
              color: "var(--db-text-primary)",
              border: "var(--db-border-width) solid var(--db-border)",
            }}
          >
            {working === "cancel" ? "Cancelling…" : "Cancel"}
          </button>
        </div>
      </div>
    );
  }

  // migrate_campaign_budget_to_ad_sets moves one campaign's budget onto its
  // ad set(s) - never a choice between budget types shown to the user, just
  // the one outcome, derived from the exact plan that will be sent to Meta
  // (lib/budgetMigration.ts).
  if (action.migrationBundle) {
    const { campaignName, totalBudgetLabel, allocationLabels } = action.migrationBundle;
    return (
      <div
        className="mt-2 rounded-[var(--db-radius-card)] p-[var(--db-card-padding)]"
        style={{ background: "var(--db-surface)", border: "var(--db-border-width) solid var(--db-border)" }}
      >
        <div className="mb-3 flex items-center gap-2">
          <AlertTriangle size={18} strokeWidth={dashboardIconStrokeWidth} color="var(--db-warning-text)" />
          <p className="text-[15px] font-semibold" style={{ color: "var(--db-text-primary)" }}>
            Review before you move this budget
          </p>
        </div>

        <dl className="mb-3 space-y-1.5 text-[14px]">
          <div className="flex justify-between gap-3">
            <dt style={{ color: "var(--db-text-secondary)" }}>Campaign</dt>
            <dd className="text-right font-medium" style={{ color: "var(--db-text-primary)" }}>
              {campaignName}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt style={{ color: "var(--db-text-secondary)" }}>Total budget (unchanged)</dt>
            <dd className="text-right font-medium" style={{ color: "var(--db-text-primary)" }}>
              {totalBudgetLabel}
            </dd>
          </div>
          {allocationLabels.map((label) => (
            <div key={label} className="flex justify-between gap-3">
              <dt style={{ color: "var(--db-text-secondary)" }}>New ad set budget</dt>
              <dd className="text-right font-medium" style={{ color: "var(--db-text-primary)" }}>
                {label}
              </dd>
            </div>
          ))}
        </dl>

        <p className="mb-3 text-[13px]" style={{ color: "var(--db-text-secondary)" }}>
          Nothing currently running will be paused, and the total amount doesn&apos;t change - only where it lives.
        </p>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => send("confirm")}
            disabled={working !== null}
            className="rounded-[var(--db-radius-pill)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            style={{ background: "var(--db-accent)" }}
          >
            {working === "confirm" ? "Moving…" : "Move the budget"}
          </button>
          <button
            type="button"
            onClick={() => send("cancel")}
            disabled={working !== null}
            className="rounded-[var(--db-radius-pill)] px-4 py-2 text-sm font-medium disabled:opacity-50"
            style={{
              background: "var(--db-surface-2)",
              color: "var(--db-text-primary)",
              border: "var(--db-border-width) solid var(--db-border)",
            }}
          >
            {working === "cancel" ? "Cancelling…" : "Cancel"}
          </button>
        </div>
      </div>
    );
  }

  // delete_or_archive_object - names the object, states its real spend, and
  // warns plainly about what happens. Whether it's actually a delete or an
  // archive was already decided (lib/deleteCardFields.ts) before this card
  // was ever built - there is no choice to offer here, just one action.
  if (action.deleteBundle) {
    const { objectLabel, objectName, spendLabel, actionLabel, warningLabel, action: deleteAction } = action.deleteBundle;
    return (
      <div
        className="mt-2 rounded-[var(--db-radius-card)] p-[var(--db-card-padding)]"
        style={{ background: "var(--db-surface)", border: "var(--db-border-width) solid var(--db-danger-bg)" }}
      >
        <div className="mb-3 flex items-center gap-2">
          <AlertTriangle size={18} strokeWidth={dashboardIconStrokeWidth} color="var(--db-danger-text)" />
          <p className="text-[15px] font-semibold" style={{ color: "var(--db-text-primary)" }}>
            {deleteAction === "delete" ? "Permanently delete this?" : "Archive this?"}
          </p>
        </div>

        <dl className="mb-3 space-y-1.5 text-[14px]">
          <div className="flex justify-between gap-3">
            <dt style={{ color: "var(--db-text-secondary)" }}>{objectLabel}</dt>
            <dd className="text-right font-medium" style={{ color: "var(--db-text-primary)" }}>
              {objectName}
            </dd>
          </div>
        </dl>

        <p className="mb-2 text-[13px]" style={{ color: "var(--db-text-secondary)" }}>
          {spendLabel}
        </p>

        <div
          className="mb-3 flex items-start gap-2 rounded-[var(--db-radius-pill)] p-3 text-[13px] font-semibold"
          style={{ background: "var(--db-danger-bg)", color: "var(--db-danger-text)" }}
        >
          <AlertTriangle size={16} strokeWidth={dashboardIconStrokeWidth} className="mt-0.5 shrink-0" />
          <span>{warningLabel}</span>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => send("confirm")}
            disabled={working !== null}
            className="rounded-[var(--db-radius-pill)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            style={{ background: deleteAction === "delete" ? "var(--db-danger-text)" : "var(--db-accent)" }}
          >
            {working === "confirm" ? "Working…" : actionLabel.charAt(0).toUpperCase() + actionLabel.slice(1)}
          </button>
          <button
            type="button"
            onClick={() => send("cancel")}
            disabled={working !== null}
            className="rounded-[var(--db-radius-pill)] px-4 py-2 text-sm font-medium disabled:opacity-50"
            style={{
              background: "var(--db-surface-2)",
              color: "var(--db-text-primary)",
              border: "var(--db-border-width) solid var(--db-border)",
            }}
          >
            {working === "cancel" ? "Cancelling…" : "Cancel"}
          </button>
        </div>
      </div>
    );
  }

  // activate_campaign turns an already-built, currently-paused campaign
  // fully on (campaign + every ad set + every ad) - a distinct, plainer
  // card than the 3-object launch review above, since there's nothing new
  // being built here, just real spend starting on something that already
  // exists. Every field is action.activateBundle, derived server-side
  // (lib/activateCampaignCardFields.ts) from the real budget the model
  // looked up - never restated independently here.
  if (action.activateBundle) {
    const { campaignName, budgetLabel } = action.activateBundle;
    return (
      <div
        className="mt-2 rounded-[var(--db-radius-card)] p-[var(--db-card-padding)]"
        style={{ background: "var(--db-surface)", border: "var(--db-border-width) solid var(--db-warning-bg)" }}
      >
        <div className="mb-3 flex items-center gap-2">
          <AlertTriangle size={18} strokeWidth={dashboardIconStrokeWidth} color="var(--db-warning-text)" />
          <p className="text-[15px] font-semibold" style={{ color: "var(--db-text-primary)" }}>
            Turn this campaign on?
          </p>
        </div>

        <dl className="mb-3 space-y-1.5 text-[14px]">
          <div className="flex justify-between gap-3">
            <dt style={{ color: "var(--db-text-secondary)" }}>Campaign</dt>
            <dd className="text-right font-medium" style={{ color: "var(--db-text-primary)" }}>
              {campaignName}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt style={{ color: "var(--db-text-secondary)" }}>Budget</dt>
            <dd className="text-right font-medium" style={{ color: "var(--db-text-primary)" }}>
              {budgetLabel}
            </dd>
          </div>
        </dl>

        <div
          className="mb-3 flex items-start gap-2 rounded-[var(--db-radius-pill)] p-3 text-[13px] font-semibold"
          style={{ background: "var(--db-warning-bg)", color: "var(--db-warning-text)" }}
        >
          <DollarSign size={16} strokeWidth={dashboardIconStrokeWidth} className="mt-0.5 shrink-0" />
          <span>This will start spending up to {budgetLabel} on your Meta ad account immediately.</span>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => send("confirm")}
            disabled={working !== null}
            className="rounded-[var(--db-radius-pill)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            style={{ background: "var(--db-accent)" }}
          >
            {working === "confirm" ? "Turning on…" : "Turn it on"}
          </button>
          <button
            type="button"
            onClick={() => send("cancel")}
            disabled={working !== null}
            className="rounded-[var(--db-radius-pill)] px-4 py-2 text-sm font-medium disabled:opacity-50"
            style={{
              background: "var(--db-surface-2)",
              color: "var(--db-text-primary)",
              border: "var(--db-border-width) solid var(--db-border)",
            }}
          >
            {working === "cancel" ? "Cancelling…" : "Cancel"}
          </button>
        </div>
      </div>
    );
  }

  // Spend-affecting actions (create/edit/launch/budget change on a campaign
  // or ad set - see lib/metaWriteGate.ts's spendAffecting flag) get the
  // formal spend-approval sheet: the exact required fields and copy, plus
  // "Approve & launch" instead of a generic "Confirm". Non-spend write
  // actions (e.g. pausing something, creating an ad creative) keep the
  // simpler card below.
  if (action.spendAffecting && action.spendDetails) {
    const { objectName, budget, dateRange } = action.spendDetails;
    return (
      <div
        className="mt-2 rounded-[var(--db-radius-card)] p-[var(--db-card-padding)]"
        style={{ background: "var(--db-surface)", border: "var(--db-border-width) solid var(--db-warning-bg)" }}
      >
        <div className="mb-3 flex items-center gap-2">
          <AlertTriangle size={18} strokeWidth={dashboardIconStrokeWidth} color="var(--db-warning-text)" />
          <p className="text-[15px] font-semibold" style={{ color: "var(--db-text-primary)" }}>
            Review before you launch
          </p>
        </div>

        {previewUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- a transient blob: preview, not an optimizable remote asset
          <img src={previewUrl} alt="" className="mb-3 h-28 w-full rounded-[var(--db-radius-card)] object-cover" />
        )}

        <dl className="mb-3 space-y-1.5 text-[14px]">
          <div className="flex justify-between gap-3">
            <dt style={{ color: "var(--db-text-secondary)" }}>Campaign / ad set</dt>
            <dd className="text-right font-medium" style={{ color: "var(--db-text-primary)" }}>
              {objectName}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt style={{ color: "var(--db-text-secondary)" }}>Budget</dt>
            <dd className="text-right font-medium" style={{ color: "var(--db-text-primary)" }}>
              {budget}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt style={{ color: "var(--db-text-secondary)" }}>Date range</dt>
            <dd className="text-right font-medium" style={{ color: "var(--db-text-primary)" }}>
              {dateRange}
            </dd>
          </div>
        </dl>

        <div
          className="mb-3 flex items-start gap-2 rounded-[var(--db-radius-pill)] p-3 text-[13px] font-semibold"
          style={{ background: "var(--db-warning-bg)", color: "var(--db-warning-text)" }}
        >
          <DollarSign size={16} strokeWidth={dashboardIconStrokeWidth} className="mt-0.5 shrink-0" />
          <span>This will spend money on your Meta ad account, billed to you by Meta.</span>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => send("confirm")}
            disabled={working !== null}
            className="rounded-[var(--db-radius-pill)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            style={{ background: "var(--db-accent)" }}
          >
            {working === "confirm" ? "Approving…" : "Approve & launch"}
          </button>
          <button
            type="button"
            onClick={() => send("cancel")}
            disabled={working !== null}
            className="rounded-[var(--db-radius-pill)] px-4 py-2 text-sm font-medium disabled:opacity-50"
            style={{
              background: "var(--db-surface-2)",
              color: "var(--db-text-primary)",
              border: "var(--db-border-width) solid var(--db-border)",
            }}
          >
            {working === "cancel" ? "Cancelling…" : "Cancel"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="mt-2 rounded-[var(--db-radius-card)] p-4"
      style={{ background: "var(--db-surface)", border: "var(--db-border-width) solid var(--db-border)" }}
    >
      <p className="mb-2 text-sm font-semibold" style={{ color: "var(--db-text-primary)" }}>
        ⚠️ Confirm this change to your Meta ad account
      </p>
      {previewUrl && (
        // eslint-disable-next-line @next/next/no-img-element -- a transient blob: preview, not an optimizable remote asset
        <img src={previewUrl} alt="" className="mb-2 h-28 w-full rounded-[var(--db-radius-card)] object-cover" />
      )}
      <p className="mb-3 text-sm" style={{ color: "var(--db-text-secondary)" }}>
        {action.summary}
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => send("confirm")}
          disabled={working !== null}
          className="rounded-[var(--db-radius-pill)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          style={{ background: "var(--db-accent)" }}
        >
          {working === "confirm" ? "Confirming…" : "Confirm"}
        </button>
        <button
          type="button"
          onClick={() => send("cancel")}
          disabled={working !== null}
          className="rounded-[var(--db-radius-pill)] px-4 py-2 text-sm font-medium disabled:opacity-50"
          style={{
            background: "var(--db-surface-2)",
            color: "var(--db-text-primary)",
            border: "var(--db-border-width) solid var(--db-border)",
          }}
        >
          {working === "cancel" ? "Cancelling…" : "Cancel"}
        </button>
      </div>
    </div>
  );
}
