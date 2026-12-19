import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareWriteAction } from "@/lib/metaWriteGate";
import { createPendingAction, consumePendingAction, discardPendingAction, getPendingAction } from "@/lib/pendingActions";
import { activateCampaignBundle } from "@/mcp-server/meta-client";

// Exercises the actual confirm-before-execute wiring end to end for
// activate_campaign - the same lib/pendingActions.ts + lib/metaWriteGate.ts +
// mcp-server/meta-client.ts boundary launch_campaign's own tests exercise
// (see mcp-server/__tests__/launchCampaignBundle.test.ts and
// lib/__tests__/pendingActions.test.ts). vitest.config.ts deliberately
// doesn't cover app/api/meta/confirm-action/route.ts itself (it needs a
// running server + database) - this is the part of that route's logic that
// doesn't, run through exactly as that route calls it.

const config = { accessToken: "test-token", adAccountId: "act_123" };
const userId = "user_1";

function jsonResponse(body: unknown, ok = true) {
  return { ok, status: ok ? 200 : 400, json: async () => body } as Response;
}

describe("activate_campaign confirm/cancel flow", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => {
      throw new Error("Meta should never be called before the user confirms.");
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("proposing the action never touches Meta, and cancelling discards it for good", () => {
    const prepared = prepareWriteAction("activate_campaign", {
      campaign_id: "campaign_1",
      campaign_name: "Weekday Bookings",
      budget_type: "daily",
      budget_amount: 2000,
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) throw new Error("expected ok");
    expect(prepared.spendAffecting).toBe(true);
    if (!prepared.spendAffecting) throw new Error("expected spendAffecting");

    const pending = createPendingAction(
      userId,
      "activate_campaign",
      prepared.sanitizedInput,
      prepared.summary,
      prepared.spendAffecting,
      prepared.spendDetails,
      undefined,
      undefined,
      undefined,
      undefined,
      prepared.activateBundle,
    );

    // Still just sitting there, awaiting the user's decision in the UI - never executed.
    expect(getPendingAction(pending.id)).toBeDefined();
    expect(fetchMock).not.toHaveBeenCalled();

    // Cancel: discarded, and still never executed.
    discardPendingAction(pending.id);
    expect(getPendingAction(pending.id)).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("confirming runs the real activation, and a partial failure's retry finishes the job once confirmed again", async () => {
    const prepared = prepareWriteAction("activate_campaign", {
      campaign_id: "campaign_1",
      campaign_name: "Weekday Bookings",
      budget_type: "daily",
      budget_amount: 2000,
    });
    if (!prepared.ok || !prepared.spendAffecting) throw new Error("expected a spend-affecting proposal");

    const pending = createPendingAction(
      userId,
      "activate_campaign",
      prepared.sanitizedInput,
      prepared.summary,
      prepared.spendAffecting,
      prepared.spendDetails,
      undefined,
      undefined,
      undefined,
      undefined,
      prepared.activateBundle,
    );

    // User presses Confirm: the action is consumed (can never be replayed) and executed -
    // campaign and ad set turn on fine, the ad fails.
    const action = consumePendingAction(pending.id);
    expect(action).toBeDefined();
    expect(getPendingAction(pending.id)).toBeUndefined(); // can't be confirmed twice

    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method as string | undefined) ?? "GET";
      if (url.includes("/adsets")) return jsonResponse({ data: [{ id: "adset_1", status: "PAUSED" }] });
      if (url.includes("campaign_1/ads")) return jsonResponse({ data: [{ id: "ad_1", status: "PAUSED" }] });
      if (url.includes("campaign_1")) {
        if (method === "GET") return jsonResponse({ id: "campaign_1", status: "PAUSED" });
        return jsonResponse({ success: true });
      }
      if (url.includes("adset_1")) return jsonResponse({ success: true });
      if (url.includes("/ad_1")) return jsonResponse({ error: { message: "Temporary Meta API hiccup.", code: 2 } }, false);
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    const campaignId = String(action!.input.campaign_id);
    const firstAttempt = await activateCampaignBundle(config, campaignId);
    expect(firstAttempt.failedStep).toBe("ad");
    expect(firstAttempt.campaignActivated).toBe(true);
    expect(firstAttempt.activatedAdSetIds).toEqual(["adset_1"]);

    // Same wiring app/api/meta/confirm-action/route.ts's handleActivateCampaignResult uses:
    // a fresh pending action carrying the exact same input, marked as a retry.
    const retry = createPendingAction(
      userId,
      "activate_campaign",
      { ...action!.input, retry_of_activation_failure: true },
      action!.summary,
      action!.spendAffecting,
      action!.spendDetails,
    );
    expect(getPendingAction(retry.id)?.input.retry_of_activation_failure).toBe(true);

    // User presses "Retry remaining step(s)": campaign/ad set are now reported ACTIVE (so
    // neither gets re-sent) and the ad succeeds this time - no special resume fields needed,
    // just the same campaign_id again.
    const retryAction = consumePendingAction(retry.id);
    expect(retryAction).toBeDefined();

    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method as string | undefined) ?? "GET";
      if (url.includes("/adsets")) return jsonResponse({ data: [{ id: "adset_1", status: "ACTIVE" }] });
      if (url.includes("campaign_1/ads")) return jsonResponse({ data: [{ id: "ad_1", status: "PAUSED" }] });
      if (url.includes("campaign_1")) {
        if (method === "GET") return jsonResponse({ id: "campaign_1", status: "ACTIVE" });
        throw new Error("Should not re-send status to an already-ACTIVE campaign.");
      }
      if (url.includes("adset_1")) throw new Error("Should not re-send status to an already-ACTIVE ad set.");
      if (url.includes("/ad_1")) return jsonResponse({ success: true });
      throw new Error(`Unexpected URL in test: ${url}`);
    });

    const retryCampaignId = String(retryAction!.input.campaign_id);
    const secondAttempt = await activateCampaignBundle(config, retryCampaignId);
    expect(secondAttempt.failedStep).toBeUndefined();
    expect(secondAttempt.activatedAdIds).toEqual(["ad_1"]);
  });
});
